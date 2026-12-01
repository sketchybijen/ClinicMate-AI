-- Phase 5: follow-up automations, consent-gated contact, marketing sends.
--
-- Automations only ever create TASKS for staff. They never send a message by themselves.
-- Every task is idempotent (dedupe key), so running the engine twice, or after a crash, creates nothing twice,
-- and a task a person has completed is never recreated for the same trigger.
--
-- Contact rules (one function, used by every sender): can_contact(patient, channel, purpose)
--   service    replying to someone who wrote to us, appointment admin: allowed unless withdrawn
--   reminders  appointment reminders (service-like under PECR): allowed unless withdrawn
--   recall     recall invitations: need a recorded grant for that channel
--   marketing  need a recorded grant for that channel
-- Imported contact details are never consent (the ledger cannot record a grant from an import).

-- ---------------------------------------------------------------------------
-- 1. Task kinds the engine uses; message purpose
-- ---------------------------------------------------------------------------
alter table public.follow_up_tasks drop constraint if exists follow_up_tasks_kind_check;
alter table public.follow_up_tasks add constraint follow_up_tasks_kind_check check (kind in (
  'manual', 'unanswered_enquiry', 'treatment_follow_up', 'recall', 'cancellation_follow_up',
  'appointment_request', 'handover', 'new_lead', 'awaiting_patient', 'other'));

alter table public.messages
  add column purpose text not null default 'service' check (purpose in ('service', 'marketing'));

-- ---------------------------------------------------------------------------
-- 2. Automation rules (per practice, one row per rule type; no row = the default)
-- ---------------------------------------------------------------------------
create table public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  rule_type text not null check (rule_type in ('unanswered_enquiry', 'new_lead_no_contact', 'awaiting_patient_chase')),
  enabled boolean not null default true,
  threshold_hours integer not null check (threshold_hours between 1 and 1440),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  assigned_to uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (practice_id, rule_type)
);
create trigger automation_rules_updated_at before update on public.automation_rules
  for each row execute function public.set_updated_at();
create trigger automation_rules_assignee before insert or update on public.automation_rules
  for each row execute function public.check_assignee_access();
create trigger automation_rules_audit after insert or update or delete on public.automation_rules
  for each row execute function public.audit_row_change('automation_rule');

alter table public.automation_rules enable row level security;
create policy automation_rules_select on public.automation_rules for select to authenticated
  using (public.is_practice_member(practice_id));
create policy automation_rules_insert on public.automation_rules for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'automations.manage'));
create policy automation_rules_update on public.automation_rules for update to authenticated
  using (public.has_practice_permission(practice_id, 'automations.manage'))
  with check (public.has_practice_permission(practice_id, 'automations.manage'));
create policy automation_rules_delete on public.automation_rules for delete to authenticated
  using (public.has_practice_permission(practice_id, 'automations.manage'));
-- Supabase grants new tables to the API roles by default, so every table is taken away first
-- and only the intended columns are given back.
revoke all on public.automation_rules from anon, authenticated;
grant select on public.automation_rules to authenticated;
grant insert (practice_id, rule_type, enabled, threshold_hours, priority, assigned_to) on public.automation_rules to authenticated;
grant update (enabled, threshold_hours, priority, assigned_to) on public.automation_rules to authenticated;
grant delete on public.automation_rules to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------
create or replace function public.automation_setting(p_practice_id uuid, p_rule_type text)
returns table (enabled boolean, threshold_hours integer, priority text, assigned_to uuid)
language sql stable set search_path = public as $$
  select coalesce(r.enabled, true),
         coalesce(r.threshold_hours, case p_rule_type when 'unanswered_enquiry' then 4 when 'new_lead_no_contact' then 24 else 72 end),
         coalesce(r.priority, case p_rule_type when 'awaiting_patient_chase' then 'low' else 'normal' end),
         r.assigned_to
    from (select 1) x
    left join public.automation_rules r on r.practice_id = p_practice_id and r.rule_type = p_rule_type
$$;

-- An assignee is only used while they still work in the practice.
create or replace function public.valid_assignee(p_practice_id uuid, p_user_id uuid)
returns uuid language sql stable set search_path = public as $$
  select p_user_id where p_user_id is not null and (
    exists (select 1 from public.practice_members m where m.practice_id = p_practice_id and m.user_id = p_user_id and m.status = 'active')
    or exists (select 1 from public.practices p join public.organisation_members om on om.organisation_id = p.organisation_id
               where p.id = p_practice_id and om.user_id = p_user_id))
$$;

-- ---------------------------------------------------------------------------
-- 4. The engine. Service role only. Returns how many tasks each rule created.
-- ---------------------------------------------------------------------------
create or replace function public.run_automations(p_practice_id uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_pid uuid;
  s record;
  n integer;
  v_unanswered integer := 0; v_new_leads integer := 0; v_chase integer := 0; v_practices integer := 0;
begin
  for v_pid in select id from public.practices where p_practice_id is null or id = p_practice_id loop
    v_practices := v_practices + 1;

    -- A patient wrote in and nobody (staff or assistant) has answered after their last message.
    select * into s from public.automation_setting(v_pid, 'unanswered_enquiry');
    if s.enabled then
      insert into public.follow_up_tasks (practice_id, patient_id, title, description, kind, priority, due_at, assigned_to, dedupe_key)
      select c.practice_id, c.patient_id, 'Reply to an unanswered message',
             'A patient wrote in and has not had a reply yet.', 'unanswered_enquiry', s.priority, now(),
             public.valid_assignee(c.practice_id, coalesce(c.assigned_to, s.assigned_to)),
             'unanswered:' || c.id || ':' || extract(epoch from c.last_inbound_at)::bigint
        from public.conversations c
        join public.patients p on p.id = c.patient_id and p.practice_id = c.practice_id
       where c.practice_id = v_pid and c.status = 'open' and not p.opted_out
         and c.last_inbound_at is not null
         and c.last_inbound_at < now() - make_interval(hours => s.threshold_hours)
         and c.last_inbound_at > now() - interval '14 days'
         and not exists (select 1 from public.messages m
                          where m.conversation_id = c.id and m.direction = 'outbound' and m.created_at >= c.last_inbound_at)
      on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics n = row_count; v_unanswered := v_unanswered + n;
    end if;

    -- A new enquiry nobody has followed up.
    select * into s from public.automation_setting(v_pid, 'new_lead_no_contact');
    if s.enabled then
      insert into public.follow_up_tasks (practice_id, patient_id, lead_id, title, description, kind, priority, due_at, assigned_to, dedupe_key)
      select l.practice_id, l.patient_id, l.id, 'Follow up a new enquiry',
             'This enquiry is still marked new: nobody has been in touch.', 'new_lead', s.priority, now(),
             public.valid_assignee(l.practice_id, coalesce(l.assigned_to, s.assigned_to)),
             'newlead:' || l.id
        from public.leads l
       where l.practice_id = v_pid and l.status = 'new'
         and l.created_at < now() - make_interval(hours => s.threshold_hours)
         and l.created_at > now() - interval '30 days'
      on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics n = row_count; v_new_leads := v_new_leads + n;
    end if;

    -- We asked the patient something and they have gone quiet.
    select * into s from public.automation_setting(v_pid, 'awaiting_patient_chase');
    if s.enabled then
      insert into public.follow_up_tasks (practice_id, patient_id, lead_id, title, description, kind, priority, due_at, assigned_to, dedupe_key)
      select l.practice_id, l.patient_id, l.id, 'Chase an enquiry waiting on the patient',
             'The patient has not replied since the last update.', 'awaiting_patient', s.priority, now(),
             public.valid_assignee(l.practice_id, coalesce(l.assigned_to, s.assigned_to)),
             'chase:' || l.id || ':' || extract(epoch from l.updated_at)::bigint
        from public.leads l
       where l.practice_id = v_pid and l.status = 'awaiting_patient'
         and l.updated_at < now() - make_interval(hours => s.threshold_hours)
         and l.updated_at > now() - interval '60 days'
      on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
      get diagnostics n = row_count; v_chase := v_chase + n;
    end if;
  end loop;

  return jsonb_build_object('practices', v_practices, 'unanswered_enquiry', v_unanswered,
                            'new_lead_no_contact', v_new_leads, 'awaiting_patient_chase', v_chase);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Can we contact this patient, on this channel, for this purpose?
--    Runs with the caller's rights (RLS applies). Returns {allowed, reason}.
-- ---------------------------------------------------------------------------
create or replace function public.can_contact(p_patient_id uuid, p_channel text, p_purpose text)
returns jsonb
language plpgsql stable set search_path = public as $$
declare
  v_consent_purpose text;
  v_status text;
  v_opted_out boolean;
  v_wa text;
begin
  if p_channel not in ('whatsapp', 'email') then raise exception 'unsupported channel' using errcode = '22023'; end if;
  if p_purpose not in ('service', 'reminders', 'recall', 'marketing') then raise exception 'unsupported purpose' using errcode = '22023'; end if;

  select opted_out, wa_id into v_opted_out, v_wa from public.patients where id = p_patient_id;
  if not found then return jsonb_build_object('allowed', false, 'reason', 'no_patient'); end if;
  if v_opted_out then return jsonb_build_object('allowed', false, 'reason', 'opted_out'); end if;

  v_consent_purpose := case p_purpose when 'service' then 'service_messages' else p_purpose end;
  v_status := public.consent_status(p_patient_id, v_consent_purpose, p_channel);
  if v_status = 'withdrawn' then return jsonb_build_object('allowed', false, 'reason', 'consent_withdrawn'); end if;
  if p_purpose in ('recall', 'marketing') and v_status <> 'granted' then
    return jsonb_build_object('allowed', false, 'reason', 'no_consent');
  end if;

  if p_channel = 'email' then
    if not exists (select 1 from public.patient_contacts where patient_id = p_patient_id and kind = 'email' and invalid_at is null) then
      return jsonb_build_object('allowed', false, 'reason', 'no_contact');
    end if;
  elsif v_wa is null then
    return jsonb_build_object('allowed', false, 'reason', 'no_contact');
  end if;
  return jsonb_build_object('allowed', true, 'reason', null);
end $$;

-- ---------------------------------------------------------------------------
-- 6. Marketing send: the check and the queueing are one atomic step. Service role only.
-- ---------------------------------------------------------------------------
create or replace function public.queue_marketing_message(
  p_practice_id uuid, p_conversation_id uuid, p_body text, p_sent_by uuid
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_patient uuid; v_channel text; v_check jsonb; v_result jsonb;
  v_footer constant text := E'\n\nReply STOP to opt out of marketing messages.';
begin
  select patient_id, channel into v_patient, v_channel
    from public.conversations where id = p_conversation_id and practice_id = p_practice_id;
  if v_patient is null then raise exception 'conversation not found for this practice' using errcode = 'P0002'; end if;

  v_check := public.can_contact(v_patient, v_channel, 'marketing');
  if not (v_check ->> 'allowed')::boolean then
    raise exception 'marketing not permitted: %', v_check ->> 'reason' using errcode = '42501';
  end if;

  v_result := public.queue_outbound_message(
    p_practice_id, p_conversation_id,
    case when p_body ~* 'reply stop' then p_body else rtrim(p_body) || v_footer end,
    'staff', null, p_sent_by, null);
  update public.messages set purpose = 'marketing' where id = (v_result ->> 'message_id')::uuid;
  return v_result;
end $$;

revoke execute on function public.run_automations(uuid) from public, anon, authenticated;
revoke execute on function public.queue_marketing_message(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.automation_setting(uuid, text) from public, anon;
revoke execute on function public.valid_assignee(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.can_contact(uuid, text, text) from public, anon;
grant execute on function public.automation_setting(uuid, text) to authenticated;
grant execute on function public.can_contact(uuid, text, text) to authenticated;
