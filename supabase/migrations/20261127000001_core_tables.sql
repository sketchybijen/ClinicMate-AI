-- ClinicMate AI: core schema.
-- Conventions: uuid PKs, timestamptz everywhere, every salon-owned row carries salon_id.
-- No extensions required (gen_random_uuid() is built in on Postgres 13+).

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- users: profile row mirroring auth.users (created by trigger on sign-up)
-- ---------------------------------------------------------------------------
create table public.users (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger users_updated_at before update on public.users
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.users (id, email, full_name)
  values (new.id, coalesce(new.email, ''), new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- salons + membership
-- ---------------------------------------------------------------------------
create table public.salons (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  category text not null default 'beauty'
    check (category in ('nails', 'lashes_brows', 'hair', 'beauty', 'other')),
  address text,
  phone text,
  email text,
  website text,
  timezone text not null default 'Europe/London',
  currency text not null default 'GBP' check (char_length(currency) = 3),
  -- { "mon": {"open":"09:00","close":"17:30"} | {"closed":true}, ... }
  opening_hours jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger salons_updated_at before update on public.salons
  for each row execute function public.set_updated_at();

create table public.salon_members (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  role text not null default 'staff' check (role in ('owner', 'admin', 'staff')),
  created_at timestamptz not null default now(),
  unique (salon_id, user_id)
);
create index salon_members_user_idx on public.salon_members (user_id);

create table public.salon_settings (
  salon_id uuid primary key references public.salons (id) on delete cascade,
  ai_enabled boolean not null default true,
  greeting_message text,
  cancellation_policy text,
  deposit_policy text,
  booking_instructions text,
  -- addresses that receive new-request / handover emails
  notification_emails text[] not null default '{}',
  notify_on_handoff boolean not null default true,
  notify_on_appointment_request boolean not null default true,
  data_retention_days integer not null default 365 check (data_retention_days between 30 and 3650),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger salon_settings_updated_at before update on public.salon_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- WhatsApp connection. The access token is AES-256-GCM encrypted by the
-- application (see src/lib/security/crypto.ts) before it reaches this column.
-- ---------------------------------------------------------------------------
create table public.whatsapp_accounts (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null unique references public.salons (id) on delete cascade,
  phone_number_id text not null unique,
  waba_id text,
  display_phone_number text,
  access_token_encrypted text not null,
  status text not null default 'pending'
    check (status in ('pending', 'connected', 'error', 'disconnected')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger whatsapp_accounts_updated_at before update on public.whatsapp_accounts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Customers, conversations, messages
-- ---------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  wa_id text not null,                 -- customer's WhatsApp number (digits only)
  name text,
  opted_out boolean not null default false,
  opted_out_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, wa_id)
);
create trigger customers_updated_at before update on public.customers
  for each row execute function public.set_updated_at();

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'closed')),
  ai_paused boolean not null default false,
  ai_paused_reason text,
  -- Appointment details gathered so far across turns (service_name, customer_name, ...)
  collected_fields jsonb not null default '{}'::jsonb,
  -- Drives the 24h customer-service window: free-form replies only allowed within it.
  last_inbound_at timestamptz,
  last_message_at timestamptz,
  last_message_preview text,
  unread_count integer not null default 0 check (unread_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, customer_id)
);
create index conversations_inbox_idx on public.conversations (salon_id, last_message_at desc);
create trigger conversations_updated_at before update on public.conversations
  for each row execute function public.set_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender_type text not null check (sender_type in ('customer', 'ai', 'staff', 'system')),
  wa_message_id text,                  -- WhatsApp's wamid
  message_type text not null default 'text',
  body text not null default '',
  status text not null default 'received'
    check (status in ('received', 'queued', 'sent', 'delivered', 'read', 'failed')),
  error text,
  -- AI diagnostics: intent, prompt version, handoff reason...
  ai_meta jsonb,
  -- For outbound AI replies: the inbound message this answers. Unique => never reply twice.
  in_reply_to uuid references public.messages (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index messages_conversation_idx on public.messages (conversation_id, created_at);
create index messages_salon_idx on public.messages (salon_id, created_at desc);
create unique index messages_wa_unique on public.messages (salon_id, wa_message_id)
  where wa_message_id is not null;
create unique index messages_one_ai_reply_per_inbound on public.messages (in_reply_to)
  where in_reply_to is not null and sender_type = 'ai';
create trigger messages_updated_at before update on public.messages
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Knowledge base
-- ---------------------------------------------------------------------------
create table public.services (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  category text,
  description text,
  price_cents integer check (price_cents is null or price_cents >= 0),
  price_is_from boolean not null default false,   -- "from £X"
  duration_minutes integer check (duration_minutes is null or duration_minutes between 5 and 600),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  search tsvector generated always as (
    to_tsvector('english', coalesce(name, '') || ' ' || coalesce(category, '') || ' ' || coalesce(description, ''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index services_salon_idx on public.services (salon_id, is_active, sort_order);
create index services_search_idx on public.services using gin (search);
create trigger services_updated_at before update on public.services
  for each row execute function public.set_updated_at();

create table public.faqs (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  question text not null check (char_length(question) between 1 and 300),
  answer text not null check (char_length(answer) between 1 and 2000),
  is_active boolean not null default true,
  sort_order integer not null default 0,
  search tsvector generated always as (
    to_tsvector('english', coalesce(question, '') || ' ' || coalesce(answer, ''))
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index faqs_salon_idx on public.faqs (salon_id, is_active, sort_order);
create index faqs_search_idx on public.faqs using gin (search);
create trigger faqs_updated_at before update on public.faqs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Appointment requests and handoffs
-- ---------------------------------------------------------------------------
create table public.appointment_requests (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  customer_id uuid not null references public.customers (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete set null,
  customer_name text not null,
  whatsapp_number text not null,
  service_id uuid references public.services (id) on delete set null,
  service_name text not null,
  preferred_date date not null,
  preferred_time text not null,        -- "14:30" or free text such as "after 5pm"
  notes text,
  status text not null default 'PENDING'
    check (status in ('PENDING', 'CONTACTED', 'CONFIRMED', 'DECLINED', 'CANCELLED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index appointment_requests_salon_idx on public.appointment_requests (salon_id, status, created_at desc);
create trigger appointment_requests_updated_at before update on public.appointment_requests
  for each row execute function public.set_updated_at();

create table public.handoffs (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  reason text not null check (reason in (
    'human_request', 'complaint', 'refund', 'allergy_or_reaction',
    'low_confidence', 'change_or_cancel', 'other')),
  details text,
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by uuid references public.users (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index handoffs_salon_idx on public.handoffs (salon_id, status, created_at desc);
-- At most one open handoff per conversation.
create unique index handoffs_one_open_per_conversation on public.handoffs (conversation_id)
  where status = 'open';
create trigger handoffs_updated_at before update on public.handoffs
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Infrastructure: webhook dedupe + job queue (service-role only)
-- ---------------------------------------------------------------------------
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  source text not null default 'whatsapp',
  event_id text not null,              -- wamid for messages, "<wamid>:<status>" for statuses
  salon_id uuid references public.salons (id) on delete cascade,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  unique (source, event_id)
);
create index webhook_events_received_idx on public.webhook_events (received_at);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid references public.salons (id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'completed', 'failed', 'dead')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  run_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index jobs_runnable_idx on public.jobs (run_at) where status in ('pending', 'failed');
create trigger jobs_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();
