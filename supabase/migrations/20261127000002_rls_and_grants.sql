-- Row Level Security + least-privilege grants.
--
-- Model:
--   * Browser/session clients ("authenticated" role) can only touch rows of salons they
--     are members of, and only the columns granted below.
--   * Anything the customer can trigger (messages, customers, jobs, webhook events,
--     appointment requests, handoffs creation) is written by the server with the
--     service role, which bypasses RLS. "anon" gets nothing.

-- ---------------------------------------------------------------------------
-- Membership helpers. SECURITY DEFINER so policies can consult salon_members
-- without recursing into its own RLS.
-- ---------------------------------------------------------------------------
create or replace function public.is_salon_member(p_salon_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.salon_members m
    where m.salon_id = p_salon_id and m.user_id = auth.uid()
  );
$$;

create or replace function public.has_salon_role(p_salon_id uuid, p_roles text[])
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.salon_members m
    where m.salon_id = p_salon_id and m.user_id = auth.uid() and m.role = any (p_roles)
  );
$$;

-- True when the current user shares at least one salon with p_user_id.
create or replace function public.shares_salon_with(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.salon_members mine
    join public.salon_members theirs on theirs.salon_id = mine.salon_id
    where mine.user_id = auth.uid() and theirs.user_id = p_user_id
  );
$$;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere
-- ---------------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.salons enable row level security;
alter table public.salon_members enable row level security;
alter table public.salon_settings enable row level security;
alter table public.whatsapp_accounts enable row level security;
alter table public.customers enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.services enable row level security;
alter table public.faqs enable row level security;
alter table public.appointment_requests enable row level security;
alter table public.handoffs enable row level security;
alter table public.webhook_events enable row level security;
alter table public.jobs enable row level security;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
-- users
create policy users_select on public.users for select to authenticated
  using (id = auth.uid() or public.shares_salon_with(id));
create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- salons (rows are created through create_salon_with_owner(), never by direct insert)
create policy salons_select on public.salons for select to authenticated
  using (public.is_salon_member(id));
create policy salons_update on public.salons for update to authenticated
  using (public.has_salon_role(id, array['owner', 'admin']))
  with check (public.has_salon_role(id, array['owner', 'admin']));

-- salon_members: everyone in the salon can see the team; only owners manage it.
create policy salon_members_select on public.salon_members for select to authenticated
  using (public.is_salon_member(salon_id));
create policy salon_members_insert on public.salon_members for insert to authenticated
  with check (public.has_salon_role(salon_id, array['owner']) and role <> 'owner');
create policy salon_members_update on public.salon_members for update to authenticated
  using (public.has_salon_role(salon_id, array['owner']) and role <> 'owner')
  with check (public.has_salon_role(salon_id, array['owner']) and role <> 'owner');
create policy salon_members_delete on public.salon_members for delete to authenticated
  using (public.has_salon_role(salon_id, array['owner']) and role <> 'owner');

-- salon_settings
create policy salon_settings_select on public.salon_settings for select to authenticated
  using (public.is_salon_member(salon_id));
create policy salon_settings_update on public.salon_settings for update to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']))
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));

-- whatsapp_accounts: members may see connection status (token column is not granted).
create policy whatsapp_accounts_select on public.whatsapp_accounts for select to authenticated
  using (public.is_salon_member(salon_id));

-- Read-only conversation data for members.
create policy customers_select on public.customers for select to authenticated
  using (public.is_salon_member(salon_id));
create policy messages_select on public.messages for select to authenticated
  using (public.is_salon_member(salon_id));

-- conversations: read + pause/resume (column-limited by grants below)
create policy conversations_select on public.conversations for select to authenticated
  using (public.is_salon_member(salon_id));
create policy conversations_update on public.conversations for update to authenticated
  using (public.is_salon_member(salon_id)) with check (public.is_salon_member(salon_id));

-- services / faqs: members read, owners and admins write
create policy services_select on public.services for select to authenticated
  using (public.is_salon_member(salon_id));
create policy services_insert on public.services for insert to authenticated
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));
create policy services_update on public.services for update to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']))
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));
create policy services_delete on public.services for delete to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']));

create policy faqs_select on public.faqs for select to authenticated
  using (public.is_salon_member(salon_id));
create policy faqs_insert on public.faqs for insert to authenticated
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));
create policy faqs_update on public.faqs for update to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']))
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));
create policy faqs_delete on public.faqs for delete to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']));

-- appointment_requests / handoffs: members read and update status (any role)
create policy appointment_requests_select on public.appointment_requests for select to authenticated
  using (public.is_salon_member(salon_id));
create policy appointment_requests_update on public.appointment_requests for update to authenticated
  using (public.is_salon_member(salon_id)) with check (public.is_salon_member(salon_id));

create policy handoffs_select on public.handoffs for select to authenticated
  using (public.is_salon_member(salon_id));
create policy handoffs_update on public.handoffs for update to authenticated
  using (public.is_salon_member(salon_id)) with check (public.is_salon_member(salon_id));

-- webhook_events and jobs: RLS on, no policies => only the service role can touch them.

-- ---------------------------------------------------------------------------
-- Grants (defence in depth beneath RLS)
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon;

grant select on public.users, public.salons, public.salon_members, public.salon_settings,
  public.customers, public.messages, public.conversations, public.services, public.faqs,
  public.appointment_requests, public.handoffs to authenticated;

-- Never grant the encrypted token column to browser sessions.
grant select (id, salon_id, phone_number_id, waba_id, display_phone_number, status,
  last_error, created_at, updated_at) on public.whatsapp_accounts to authenticated;

grant update (full_name) on public.users to authenticated;
grant update (name, category, address, phone, email, website, timezone, currency, opening_hours)
  on public.salons to authenticated;
grant update (ai_enabled, greeting_message, cancellation_policy, deposit_policy,
  booking_instructions, notification_emails, notify_on_handoff, notify_on_appointment_request,
  data_retention_days) on public.salon_settings to authenticated;
grant insert (salon_id, user_id, role), update (role), delete on public.salon_members to authenticated;
grant update (status, ai_paused, ai_paused_reason, unread_count) on public.conversations to authenticated;
grant insert (salon_id, name, category, description, price_cents, price_is_from,
  duration_minutes, is_active, sort_order),
  update (name, category, description, price_cents, price_is_from, duration_minutes,
  is_active, sort_order),
  delete on public.services to authenticated;
grant insert (salon_id, question, answer, is_active, sort_order),
  update (question, answer, is_active, sort_order),
  delete on public.faqs to authenticated;
grant update (status) on public.appointment_requests to authenticated;
grant update (status, resolved_by, resolved_at, details) on public.handoffs to authenticated;

-- Helper functions must be callable by signed-in users (policies evaluate as that user).
grant execute on function public.is_salon_member(uuid) to authenticated;
grant execute on function public.has_salon_role(uuid, text[]) to authenticated;
grant execute on function public.shares_salon_with(uuid) to authenticated;
