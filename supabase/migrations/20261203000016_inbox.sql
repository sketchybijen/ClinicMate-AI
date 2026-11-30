-- Phase 4: unified inbox (schema, RLS, grants).
--
--   * conversations gain a channel (whatsapp | email), a subject, an assignee and a location. There
--     is now one conversation per patient PER CHANNEL.
--   * messages can carry an email message id and the statuses bounced / complained.
--   * conversation_notes   internal staff notes (append-only, never sent to the patient)
--   * message_templates    reusable replies (administrative or marketing; marketing cannot be sent
--                          until the Phase 5 eligibility checks exist)
--   * email_accounts       the practice's sending identity and inbound routing token
--   * message_suggestions  a drafted reply from the assistant that a person approves; email is NEVER
--                          auto-replied, it only produces suggestions
--   * patients / leads / contacts can originate from email; contacts can be marked invalid (bounce)
--   * new permission templates.manage
--
-- Functions and the changes to the messaging functions are in migration 17.

-- ---------------------------------------------------------------------------
-- 1. Permission
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('templates.manage', 'Create and edit message templates');
insert into public.role_permissions (role, permission) values
  ('organisation_owner', 'templates.manage'),
  ('practice_manager', 'templates.manage');

-- ---------------------------------------------------------------------------
-- 2. Conversations: channel, subject, assignee, location. One thread per patient per channel.
-- ---------------------------------------------------------------------------
alter table public.conversations drop constraint conversations_salon_id_customer_id_key;
alter table public.conversations
  add column channel text not null default 'whatsapp' check (channel in ('whatsapp', 'email')),
  add column subject text check (subject is null or char_length(subject) <= 300),
  add column assigned_to uuid references public.users (id) on delete set null,
  add column assigned_at timestamptz,
  add column location_id uuid,
  add constraint conversations_one_per_patient_channel unique (practice_id, patient_id, channel),
  add foreign key (practice_id, location_id) references public.locations (practice_id, id) on delete set null (location_id);
create index conversations_assigned_idx on public.conversations (practice_id, assigned_to, status);
create index conversations_inbox_channel_idx on public.conversations (practice_id, channel, last_message_at desc);

-- ---------------------------------------------------------------------------
-- 3. Messages: email ids and delivery outcomes
-- ---------------------------------------------------------------------------
alter table public.messages drop constraint messages_status_check;
alter table public.messages
  add constraint messages_status_check check (status in ('received', 'queued', 'sent', 'delivered', 'read', 'failed', 'bounced', 'complained')),
  add column email_message_id text;
create unique index messages_email_unique on public.messages (practice_id, email_message_id) where email_message_id is not null;

-- ---------------------------------------------------------------------------
-- 4. Email can create patients, enquiries and contacts; a bounced address is marked invalid
-- ---------------------------------------------------------------------------
alter table public.patients drop constraint patients_source_check;
alter table public.patients add constraint patients_source_check check (source in ('whatsapp', 'email', 'manual', 'csv_import', 'pms_sync'));
alter table public.patient_contacts drop constraint patient_contacts_source_check;
alter table public.patient_contacts
  add constraint patient_contacts_source_check check (source in ('manual', 'whatsapp', 'email', 'csv_import', 'pms_sync')),
  add column invalid_at timestamptz,
  add column invalid_reason text check (invalid_reason is null or char_length(invalid_reason) <= 200);
alter table public.leads drop constraint leads_source_check;
alter table public.leads add constraint leads_source_check check (source in ('whatsapp', 'email', 'phone', 'walk_in', 'website', 'referral', 'manual', 'other'));

-- ---------------------------------------------------------------------------
-- 5. Staff notes (internal)
-- ---------------------------------------------------------------------------
create table public.conversation_notes (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  conversation_id uuid not null,
  body text not null check (char_length(btrim(body)) between 1 and 2000),   -- administrative: no clinical information
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (practice_id, conversation_id) references public.conversations (practice_id, id) on delete cascade
);
create index conversation_notes_idx on public.conversation_notes (conversation_id, created_at);

-- ---------------------------------------------------------------------------
-- 6. Message templates
-- ---------------------------------------------------------------------------
create table public.message_templates (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  channel text not null default 'any' check (channel in ('any', 'whatsapp', 'email')),
  -- marketing templates cannot be sent until Phase 5's consent and suppression checks exist
  category text not null default 'administrative' check (category in ('administrative', 'marketing')),
  subject text check (subject is null or char_length(subject) <= 200),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  -- WhatsApp only allows free text inside the 24-hour window; outside it needs a template Meta approved.
  whatsapp_template_name text check (whatsapp_template_name is null or (whatsapp_template_name ~ '^[a-z0-9_]+$' and char_length(whatsapp_template_name) <= 512)),
  whatsapp_status text not null default 'not_submitted' check (whatsapp_status in ('not_submitted', 'pending', 'approved', 'rejected')),
  is_active boolean not null default true,
  created_by uuid references public.users (id) on delete set null,
  updated_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index message_templates_name on public.message_templates (practice_id, lower(name));
create trigger message_templates_updated_at before update on public.message_templates for each row execute function public.set_updated_at();
create trigger message_templates_actor before insert or update on public.message_templates for each row execute function public.set_actor_columns();

-- ---------------------------------------------------------------------------
-- 7. Email accounts: the sending identity and the token that routes inbound mail to a practice.
--    No secrets here (the provider API key is an environment variable).
-- ---------------------------------------------------------------------------
create table public.email_accounts (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null unique references public.practices (id) on delete cascade,
  provider text not null default 'resend' check (provider in ('resend')),
  from_name text not null check (char_length(btrim(from_name)) between 1 and 100),
  from_email text not null check (from_email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' and char_length(from_email) <= 200),
  reply_to text check (reply_to is null or reply_to ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  -- Mail sent to <inbound_token>@<inbound domain> is routed to this practice. Server-generated.
  inbound_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  domain_status text not null default 'unverified' check (domain_status in ('unverified', 'pending', 'verified', 'failed')),
  status text not null default 'pending' check (status in ('pending', 'connected', 'error', 'disconnected')),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger email_accounts_updated_at before update on public.email_accounts for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 8. Assistant suggestions: a drafted reply a person approves. Never sent by itself.
-- ---------------------------------------------------------------------------
create table public.message_suggestions (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  conversation_id uuid not null,
  in_reply_to uuid not null references public.messages (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  meta jsonb,                       -- intent, prompt version, handover reason: never patient identifiers
  status text not null default 'pending' check (status in ('pending', 'used', 'dismissed')),
  resolved_by uuid references public.users (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (practice_id, conversation_id) references public.conversations (practice_id, id) on delete cascade,
  unique (in_reply_to)              -- one suggestion per inbound message
);
create index message_suggestions_idx on public.message_suggestions (conversation_id, status, created_at desc);

-- ---------------------------------------------------------------------------
-- 9. RLS and grants
-- ---------------------------------------------------------------------------
alter table public.conversation_notes enable row level security;
alter table public.message_templates enable row level security;
alter table public.email_accounts enable row level security;
alter table public.message_suggestions enable row level security;

create policy conversation_notes_select on public.conversation_notes for select to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.view'));
create policy conversation_notes_insert on public.conversation_notes for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'conversations.reply'));

create policy message_templates_select on public.message_templates for select to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.view'));
create policy message_templates_insert on public.message_templates for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'templates.manage'));
create policy message_templates_update on public.message_templates for update to authenticated
  using (public.has_practice_permission(practice_id, 'templates.manage'))
  with check (public.has_practice_permission(practice_id, 'templates.manage'));
create policy message_templates_delete on public.message_templates for delete to authenticated
  using (public.has_practice_permission(practice_id, 'templates.manage'));

create policy email_accounts_select on public.email_accounts for select to authenticated
  using (public.is_practice_member(practice_id));
create policy email_accounts_insert on public.email_accounts for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'integrations.manage'));
create policy email_accounts_update on public.email_accounts for update to authenticated
  using (public.has_practice_permission(practice_id, 'integrations.manage'))
  with check (public.has_practice_permission(practice_id, 'integrations.manage'));

create policy message_suggestions_select on public.message_suggestions for select to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.view'));

revoke all on public.conversation_notes, public.message_templates, public.email_accounts, public.message_suggestions from anon, authenticated;
grant select on public.conversation_notes, public.message_templates, public.email_accounts, public.message_suggestions to authenticated;
grant insert (practice_id, conversation_id, body) on public.conversation_notes to authenticated;
grant insert (practice_id, name, channel, category, subject, body, whatsapp_template_name, is_active),
      update (name, channel, category, subject, body, whatsapp_template_name, is_active), delete
  on public.message_templates to authenticated;
-- domain_status, status, inbound_token and last_error are written by the server only
grant insert (practice_id, from_name, from_email, reply_to), update (from_name, from_email, reply_to) on public.email_accounts to authenticated;

-- Changing the sending address invalidates the domain verification until the server re-checks it.
create or replace function public.email_accounts_before_update()
returns trigger language plpgsql as $x$
begin
  if auth.uid() is not null and new.from_email is distinct from old.from_email then
    new.domain_status := 'unverified'; new.status := 'pending'; new.last_error := null;
  end if;
  return new;
end $x$;
create trigger email_accounts_before_update before update on public.email_accounts
  for each row execute function public.email_accounts_before_update();
revoke execute on function public.email_accounts_before_update() from public, anon, authenticated;

create trigger conversation_notes_created_by before insert on public.conversation_notes
  for each row execute function public.set_created_by();
