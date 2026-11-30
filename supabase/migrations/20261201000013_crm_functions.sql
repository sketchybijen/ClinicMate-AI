-- Phase 2: Patient CRM functions and triggers.
--
--   * Triggers: contact normalisation, name sync, created_by, task/lead bookkeeping, assignee
--     check, consent -> suppression, row-level audit, audit immutability.
--   * Functions: upsert_patient_from_payload (never overwrites, reports conflicts),
--     resolve_patient_match_review, record_consent, consent_status, patient_consent_overview,
--     search_patients, patient_timeline, record_audit_event, export_patient_data, erase_patient.
--   * ingest_inbound_message / apply_ai_decision / purge_expired_data updated for patients.

-- ---------------------------------------------------------------------------
-- 1. Phone normalisation: digits with country code, no '+'. National UK numbers (leading 0) get 44.
--    The TypeScript twin (src/lib/patients/normalise.ts) must agree; both are tested on one table.
-- ---------------------------------------------------------------------------
create or replace function public.normalise_phone(p text)
returns text language sql immutable as $$
  select case
    when d.digits = '' then null
    when left(d.digits, 2) = '00' then substr(d.digits, 3)
    when d.digits ~ '^440' then '44' || substr(d.digits, 4)            -- +44 (0)7912 ...
    when left(d.raw, 1) = '+' then d.digits
    when left(d.digits, 1) = '0' and length(d.digits) between 10 and 11 then '44' || substr(d.digits, 2)
    else d.digits
  end
  from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as digits, btrim(coalesce(p, '')) as raw) d;
$$;

-- ---------------------------------------------------------------------------
-- 2. Row triggers
-- ---------------------------------------------------------------------------
create or replace function public.patient_contacts_before()
returns trigger language plpgsql as $$
begin
  if new.kind = 'email' then
    new.normalised_value := lower(btrim(new.value));
    if new.normalised_value !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
      raise exception 'invalid email address' using errcode = '23514';
    end if;
  else
    new.normalised_value := public.normalise_phone(new.value);
    if new.normalised_value is null or char_length(new.normalised_value) not between 7 and 15 then
      raise exception 'invalid phone number' using errcode = '23514';
    end if;
  end if;
  -- Only the server records imported / synchronised / WhatsApp sources.
  if auth.uid() is not null then new.source := 'manual'; end if;
  return new;
end $$;
create trigger patient_contacts_before before insert or update on public.patient_contacts
  for each row execute function public.patient_contacts_before();

create or replace function public.patients_before()
returns trigger language plpgsql as $$
begin
  -- A structured name wins over the WhatsApp profile name.
  if new.first_name is not null or new.last_name is not null then
    new.name := nullif(btrim(concat_ws(' ', new.first_name, new.last_name)), '');
  end if;
  return new;
end $$;
create trigger patients_before before insert or update on public.patients
  for each row execute function public.patients_before();

create or replace function public.set_created_by()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null then new.created_by := auth.uid(); end if;
  return new;
end $$;
create trigger leads_created_by before insert on public.leads for each row execute function public.set_created_by();
create trigger lead_activities_created_by before insert on public.lead_activities for each row execute function public.set_created_by();
create trigger follow_up_tasks_created_by before insert on public.follow_up_tasks for each row execute function public.set_created_by();

create or replace function public.follow_up_tasks_before()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if new.status = 'open' then
      new.completed_at := null; new.completed_by := null;
    else
      new.completed_at := now(); new.completed_by := auth.uid();
    end if;
  end if;
  return new;
end $$;
create trigger follow_up_tasks_before before update on public.follow_up_tasks
  for each row execute function public.follow_up_tasks_before();

create or replace function public.leads_before()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    new.closed_at := case when new.status in ('booked', 'lost', 'closed') then now() else null end;
  end if;
  return new;
end $$;
create trigger leads_before before update on public.leads for each row execute function public.leads_before();

-- An assignee must be someone who can actually work in this practice.
create or replace function public.check_assignee_access()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_to is not null and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    if not exists (select 1 from public.practice_members m
                   where m.practice_id = new.practice_id and m.user_id = new.assigned_to and m.status = 'active')
       and not exists (select 1 from public.practices p
                       join public.organisation_members om on om.organisation_id = p.organisation_id
                       where p.id = new.practice_id and om.user_id = new.assigned_to) then
      raise exception 'the assignee has no access to this practice' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger leads_assignee before insert or update on public.leads for each row execute function public.check_assignee_access();
create trigger follow_up_tasks_assignee before insert or update on public.follow_up_tasks for each row execute function public.check_assignee_access();

-- A withdrawal of all messages (or a fresh opt-in) updates the fast stop flag the senders check.
create or replace function public.consent_apply_suppression()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.purpose = 'all_messages' then
    update public.patients
       set opted_out = (new.status = 'withdrawn'),
           opted_out_at = case when new.status = 'withdrawn' then new.recorded_at else null end
     where id = new.patient_id;
  end if;
  return new;
end $$;
create trigger consent_records_suppression after insert on public.consent_records
  for each row execute function public.consent_apply_suppression();

-- ---------------------------------------------------------------------------
-- 3. Audit log: row-level triggers (what changed, never the values) and immutability.
--    actor_type is 'ai' while apply_ai_decision runs, 'user' for a signed-in user, else 'system'.
-- ---------------------------------------------------------------------------
create or replace function public.audit_actor_type()
returns text language sql stable as $$
  select coalesce(nullif(current_setting('clinicmate.actor', true), ''),
                  case when auth.uid() is null then 'system' else 'user' end);
$$;

create or replace function public.audit_row_change()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_entity text := tg_argv[0];
  v_row jsonb;
  v_changed text[];
  v_meta jsonb := '{}'::jsonb;
  v_extras jsonb;
begin
  if tg_op = 'DELETE' then v_row := to_jsonb(old); else v_row := to_jsonb(new); end if;

  if tg_op = 'UPDATE' then
    select array_agg(e.key order by e.key) into v_changed
      from jsonb_each(v_row) e
     where e.value is distinct from (to_jsonb(old) -> e.key) and e.key not in ('updated_at', 'search_text');
    if v_changed is null then return new; end if;                       -- nothing meaningful changed
    v_meta := jsonb_build_object('changed_fields', to_jsonb(v_changed));
  end if;

  -- A short allow-list of low-sensitivity scalars. Values of personal fields are never copied.
  select coalesce(jsonb_object_agg(k, v_row -> k), '{}'::jsonb) into v_extras
    from unnest(array['kind', 'purpose', 'channel', 'status', 'source', 'role', 'user_id', 'patient_id']) k
   where v_row ? k and v_row -> k <> 'null'::jsonb;
  v_meta := v_meta || v_extras;

  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values ((v_row ->> 'practice_id')::uuid, auth.uid(), public.audit_actor_type(),
          v_entity || '.' || case tg_op when 'INSERT' then 'create' when 'UPDATE' then 'update' else 'delete' end,
          v_entity, coalesce(v_row ->> 'id', v_row ->> 'patient_id')::uuid, v_meta);
  return coalesce(new, old);
end $$;

create trigger patients_audit after insert or update or delete on public.patients
  for each row execute function public.audit_row_change('patient');
create trigger patient_contacts_audit after insert or update or delete on public.patient_contacts
  for each row execute function public.audit_row_change('patient_contact');
create trigger patient_preferences_audit after insert or update or delete on public.patient_preferences
  for each row execute function public.audit_row_change('patient_preferences');
create trigger patient_external_ids_audit after insert or update or delete on public.patient_external_ids
  for each row execute function public.audit_row_change('patient_external_id');
create trigger consent_records_audit after insert on public.consent_records
  for each row execute function public.audit_row_change('consent');
create trigger practice_members_audit after insert or update or delete on public.practice_members
  for each row execute function public.audit_row_change('member');
create trigger patient_match_reviews_audit after update on public.patient_match_reviews
  for each row execute function public.audit_row_change('patient_match_review');

create or replace function public.audit_logs_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'audit_logs is append-only' using errcode = '42501';
end $$;
create trigger audit_logs_no_change before update or delete on public.audit_logs
  for each row execute function public.audit_logs_immutable();
create trigger audit_logs_no_truncate before truncate on public.audit_logs
  for each statement execute function public.audit_logs_immutable();

-- The consent ledger is append-only for everyone, the server included. (Deleting a patient removes
-- their rows by cascade; that is erasure, not editing history.)
create or replace function public.consent_records_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'consent_records is append-only: record a new entry instead' using errcode = '42501';
end $$;
create trigger consent_records_no_update before update on public.consent_records
  for each row execute function public.consent_records_immutable();
revoke execute on function public.consent_records_immutable() from public, anon, authenticated;

-- Read events (opening a record, exporting) cannot be seen by row triggers: the application records
-- them here. The actor is always auth.uid(); the action list is closed.
create or replace function public.record_audit_event(
  p_practice_id uuid, p_action text, p_entity_type text, p_entity_id uuid, p_metadata jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_action not in ('patient.view', 'patient.export') then
    raise exception 'unsupported audit action' using errcode = '22023';
  end if;
  if not public.has_practice_permission(p_practice_id, 'patients.view') then
    raise exception 'no permission' using errcode = '42501';
  end if;
  if p_entity_type = 'patient' and not exists (select 1 from public.patients where id = p_entity_id and practice_id = p_practice_id) then
    raise exception 'patient not found for this practice' using errcode = 'P0002';
  end if;
  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (p_practice_id, auth.uid(), 'user', p_action, p_entity_type, p_entity_id, coalesce(p_metadata, '{}'::jsonb))
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Creating / updating a patient from a normalised record (manual, import or sync).
--    NEVER overwrites a value that already exists: differences are reported as conflicts.
--    Blank fields are filled; contacts and the external id are added if missing.
--    Payload keys: first_name, last_name, preferred_name, date_of_birth (ISO), mobile, phone, email,
--    external_system, external_id, status, source (manual | csv_import | pms_sync).
-- ---------------------------------------------------------------------------
create or replace function public.upsert_patient_from_payload(p_practice_id uuid, p_payload jsonb, p_target uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_source text := coalesce(nullif(p_payload ->> 'source', ''), 'manual');
  v_patient uuid := p_target;
  v_created boolean := false;
  v_filled text[] := '{}';
  v_conflicts text[] := '{}';
  v_row public.patients%rowtype;
  v_field text; v_val text; v_old text;
  v_kind text; v_norm text;
  v_system text := lower(nullif(btrim(p_payload ->> 'external_system'), ''));
  v_ext text := nullif(btrim(p_payload ->> 'external_id'), '');
  v_existing text;
begin
  if auth.uid() is not null and not public.has_practice_permission(p_practice_id, 'patients.edit') then
    raise exception 'you do not have permission to edit patients' using errcode = '42501';
  end if;
  if v_source not in ('manual', 'csv_import', 'pms_sync') then
    raise exception 'invalid source %', v_source using errcode = '22023';
  end if;

  if p_target is null then
    insert into public.patients (practice_id, first_name, last_name, preferred_name, date_of_birth, status, source)
    values (p_practice_id,
            nullif(btrim(p_payload ->> 'first_name'), ''), nullif(btrim(p_payload ->> 'last_name'), ''),
            nullif(btrim(p_payload ->> 'preferred_name'), ''), nullif(p_payload ->> 'date_of_birth', '')::date,
            coalesce(nullif(p_payload ->> 'status', ''), 'active'), v_source)
    returning id into v_patient;
    v_created := true;
  else
    select * into v_row from public.patients where id = p_target and practice_id = p_practice_id for update;
    if not found then
      raise exception 'patient not found for this practice' using errcode = 'P0002';
    end if;
    foreach v_field in array array['first_name', 'last_name', 'preferred_name', 'date_of_birth'] loop
      v_val := nullif(btrim(p_payload ->> v_field), '');
      continue when v_val is null;
      v_old := to_jsonb(v_row) ->> v_field;
      if v_old is null then
        v_filled := v_filled || v_field;
      elsif lower(v_old) is distinct from lower(v_val) then
        v_conflicts := v_conflicts || v_field;                          -- reported, never overwritten
      end if;
    end loop;
    update public.patients set
      first_name = coalesce(first_name, nullif(btrim(p_payload ->> 'first_name'), '')),
      last_name = coalesce(last_name, nullif(btrim(p_payload ->> 'last_name'), '')),
      preferred_name = coalesce(preferred_name, nullif(btrim(p_payload ->> 'preferred_name'), '')),
      date_of_birth = coalesce(date_of_birth, nullif(p_payload ->> 'date_of_birth', '')::date)
    where id = v_patient;
  end if;

  foreach v_kind in array array['mobile', 'phone', 'email'] loop
    v_val := nullif(btrim(p_payload ->> v_kind), '');
    continue when v_val is null;
    v_norm := case when v_kind = 'email' then lower(v_val) else public.normalise_phone(v_val) end;
    continue when v_norm is null;
    if not exists (select 1 from public.patient_contacts where patient_id = v_patient and kind = v_kind and normalised_value = v_norm) then
      insert into public.patient_contacts (practice_id, patient_id, kind, value, is_primary, source)
      values (p_practice_id, v_patient, v_kind, v_val,
              not exists (select 1 from public.patient_contacts where patient_id = v_patient and kind = v_kind and is_primary),
              case when auth.uid() is null then v_source else 'manual' end);
      if not v_created then v_filled := v_filled || v_kind; end if;
    end if;
  end loop;

  if v_system is not null and v_ext is not null then
    select external_id into v_existing from public.patient_external_ids where patient_id = v_patient and system = v_system;
    if v_existing is null then
      insert into public.patient_external_ids (practice_id, patient_id, system, external_id, last_synced_at)
      values (p_practice_id, v_patient, v_system, v_ext, case when v_source = 'pms_sync' then now() end)
      on conflict (practice_id, system, external_id) do nothing;
      if not found then v_conflicts := array_append(v_conflicts, 'external_id'); end if;   -- already belongs to another patient
    elsif v_existing <> v_ext then
      v_conflicts := array_append(v_conflicts, 'external_id');
    end if;
  end if;

  return jsonb_build_object('patient_id', v_patient, 'created', v_created, 'filled', to_jsonb(v_filled), 'conflicts', to_jsonb(v_conflicts));
end $$;

-- A person decides an uncertain match: link to one of the candidates (fills blanks only), create a
-- new patient, or dismiss. Clears the stored incoming record afterwards.
create or replace function public.resolve_patient_match_review(p_review_id uuid, p_action text, p_patient_id uuid default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_review public.patient_match_reviews%rowtype;
  v_result jsonb := '{}'::jsonb;
  v_target uuid;
begin
  select * into v_review from public.patient_match_reviews where id = p_review_id for update;
  if not found or not public.has_practice_permission(v_review.practice_id, 'patients.edit') then
    raise exception 'review not found or no permission' using errcode = '42501';
  end if;
  if v_review.status <> 'pending' then
    raise exception 'this review has already been resolved' using errcode = '23505';
  end if;
  if p_action not in ('link', 'create', 'dismiss') then
    raise exception 'invalid action' using errcode = '22023';
  end if;

  if p_action = 'link' then
    if p_patient_id is null or not exists (
      select 1 from jsonb_array_elements(v_review.candidates) c where (c ->> 'patient_id')::uuid = p_patient_id
    ) then
      raise exception 'the patient is not one of this review''s candidates' using errcode = '22023';
    end if;
    v_result := public.upsert_patient_from_payload(v_review.practice_id, v_review.incoming, p_patient_id);
    v_target := p_patient_id;
  elsif p_action = 'create' then
    v_result := public.upsert_patient_from_payload(v_review.practice_id, v_review.incoming, null);
    v_target := (v_result ->> 'patient_id')::uuid;
  end if;

  update public.patient_match_reviews
     set status = case p_action when 'link' then 'linked' when 'create' then 'created' else 'dismissed' end,
         resolved_patient_id = v_target, resolved_by = auth.uid(), resolved_at = now(), incoming = null
   where id = p_review_id;
  return v_result || jsonb_build_object('review_id', p_review_id, 'action', p_action);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Consent
-- ---------------------------------------------------------------------------
create or replace function public.record_consent(
  p_patient_id uuid, p_purpose text, p_channel text, p_status text, p_source text, p_evidence text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_practice uuid; v_id uuid;
begin
  select practice_id into v_practice from public.patients where id = p_patient_id;
  if v_practice is null or not public.has_practice_permission(v_practice, 'patients.edit') then
    raise exception 'patient not found or no permission' using errcode = '42501';
  end if;
  if p_source in ('stop_keyword', 'system') then
    raise exception 'that source is reserved for automatic records' using errcode = '22023';
  end if;
  insert into public.consent_records (practice_id, patient_id, purpose, channel, status, source, evidence, recorded_by)
  values (v_practice, p_patient_id, p_purpose, p_channel, p_status, p_source, nullif(btrim(p_evidence), ''), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- The effective position for one purpose and channel. A withdrawal of all messages overrides
-- everything recorded before it; later specific grants (with evidence) are honoured again.
create or replace function public.consent_status(p_patient_id uuid, p_purpose text, p_channel text)
returns text
language plpgsql stable set search_path = public as $$
declare v_opted_out boolean; v_all_withdrawn timestamptz; v_status text; v_at timestamptz;
begin
  select opted_out into v_opted_out from public.patients where id = p_patient_id;
  if coalesce(v_opted_out, false) then return 'withdrawn'; end if;
  select max(recorded_at) into v_all_withdrawn from public.consent_records
   where patient_id = p_patient_id and purpose = 'all_messages' and status = 'withdrawn';
  select status, recorded_at into v_status, v_at from public.consent_records
   where patient_id = p_patient_id and purpose = p_purpose and channel = p_channel
   order by recorded_at desc, id desc limit 1;
  if v_status is null then return 'none'; end if;
  if v_all_withdrawn is not null and v_at <= v_all_withdrawn then return 'withdrawn'; end if;
  return v_status;
end $$;

create or replace function public.patient_consent_overview(p_patient_id uuid)
returns table (purpose text, channel text, status text, source text, recorded_at timestamptz)
language sql stable set search_path = public as $$
  select distinct on (c.purpose, c.channel)
         c.purpose, c.channel, public.consent_status(p_patient_id, c.purpose, c.channel), c.source, c.recorded_at
    from public.consent_records c
   where c.patient_id = p_patient_id
   order by c.purpose, c.channel, c.recorded_at desc, c.id desc;
$$;

-- ---------------------------------------------------------------------------
-- 6. Search and timeline (SECURITY INVOKER: RLS decides what the caller may see)
-- ---------------------------------------------------------------------------
create or replace function public.search_patients(
  p_practice_id uuid, p_query text default null, p_status text default null, p_limit integer default 25, p_offset integer default 0
) returns table (
  id uuid, display_name text, first_name text, last_name text, date_of_birth date, status text, source text,
  opted_out boolean, primary_phone text, primary_email text, last_message_at timestamptz
)
language sql stable set search_path = public as $$
  with q as (
    select lower(btrim(coalesce(p_query, ''))) as t,
           regexp_replace(coalesce(public.normalise_phone(p_query), ''), '^44', '') as digits
  ), pat as (
    select t, digits, replace(replace(replace(t, '\', '\\'), '%', '\%'), '_', '\_') as esc from q
  )
  select p.id,
         coalesce(nullif(btrim(concat_ws(' ', p.first_name, p.last_name)), ''), p.name, '+' || p.wa_id, 'Unnamed') as display_name,
         p.first_name, p.last_name, p.date_of_birth, p.status, p.source, p.opted_out,
         (select c.value from public.patient_contacts c where c.patient_id = p.id and c.kind in ('mobile', 'phone')
           order by c.is_primary desc, c.created_at limit 1) as primary_phone,
         (select c.value from public.patient_contacts c where c.patient_id = p.id and c.kind = 'email'
           order by c.is_primary desc, c.created_at limit 1) as primary_email,
         (select max(cv.last_message_at) from public.conversations cv where cv.patient_id = p.id) as last_message_at
    from public.patients p, pat
   where p.practice_id = p_practice_id
     and ((p_status is null and p.status <> 'archived') or p.status = p_status)
     and (pat.t = ''
          or p.search_text like '%' || pat.esc || '%'
          or p.date_of_birth::text = pat.t
          or (char_length(pat.digits) >= 4 and (
                p.wa_id like '%' || pat.digits || '%'
                or exists (select 1 from public.patient_contacts c where c.patient_id = p.id and c.kind in ('mobile', 'phone')
                            and c.normalised_value like '%' || pat.digits || '%')))
          or exists (select 1 from public.patient_contacts c where c.patient_id = p.id and c.kind = 'email'
                      and c.normalised_value like '%' || pat.esc || '%')
          or exists (select 1 from public.patient_external_ids x where x.patient_id = p.id and lower(x.external_id) = pat.t))
   order by (case when pat.t <> '' and p.search_text like pat.esc || '%' then 0 else 1 end),
            lower(coalesce(p.last_name, p.name, '')), lower(coalesce(p.first_name, '')), p.created_at
   limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0);
$$;

create or replace function public.patient_timeline(p_patient_id uuid, p_limit integer default 50, p_offset integer default 0)
returns table (occurred_at timestamptz, kind text, title text, detail text, ref_id uuid, actor_user_id uuid)
language sql stable set search_path = public as $$
  select * from (
    select p.created_at as occurred_at, 'patient_created'::text as kind,
           case p.source when 'whatsapp' then 'First contact on WhatsApp' when 'manual' then 'Added by staff'
                         when 'csv_import' then 'Imported from a file' else 'Synchronised from the practice system' end as title,
           null::text as detail, p.id as ref_id, null::uuid as actor_user_id
      from public.patients p where p.id = p_patient_id
    union all
    select m.created_at, case m.direction when 'inbound' then 'message_in' else 'message_out' end,
           case m.sender_type when 'customer' then 'Patient message' when 'ai' then 'Assistant reply' when 'staff' then 'Staff reply' else 'System message' end,
           left(m.body, 200), m.id, m.sent_by
      from public.messages m join public.conversations c on c.id = m.conversation_id and c.practice_id = m.practice_id
     where c.patient_id = p_patient_id
    union all
    select h.created_at, 'handover', 'Handed to the team: ' || replace(h.reason, '_', ' '), null, h.id, null
      from public.handoffs h join public.conversations c on c.id = h.conversation_id and c.practice_id = h.practice_id
     where c.patient_id = p_patient_id
    union all
    select a.created_at, 'appointment_request', 'Appointment request: ' || a.service_name || ' (' || lower(a.status) || ')', null, a.id, null
      from public.appointment_requests a where a.patient_id = p_patient_id
    union all
    select l.created_at, 'lead', 'Enquiry opened' || coalesce(': ' || l.interest, ''), null, l.id, l.created_by
      from public.leads l where l.patient_id = p_patient_id
    union all
    select la.created_at, 'lead_activity', 'Enquiry ' || replace(la.kind, '_', ' '), la.body, la.id, la.created_by
      from public.lead_activities la join public.leads l on l.id = la.lead_id and l.practice_id = la.practice_id
     where l.patient_id = p_patient_id
    union all
    select t.created_at, 'task_created', 'Task: ' || t.title, null, t.id, t.created_by
      from public.follow_up_tasks t where t.patient_id = p_patient_id
    union all
    select t.completed_at, 'task_done', 'Task ' || t.status || ': ' || t.title, null, t.id, t.completed_by
      from public.follow_up_tasks t where t.patient_id = p_patient_id and t.completed_at is not null
    union all
    select cr.recorded_at, 'consent',
           'Consent ' || cr.status || ': ' || replace(cr.purpose, '_', ' ') || ' (' || cr.channel || ')', 'Source: ' || replace(cr.source, '_', ' '), cr.id, cr.recorded_by
      from public.consent_records cr where cr.patient_id = p_patient_id
  ) e
  where e.occurred_at is not null
  order by e.occurred_at desc, e.kind, e.ref_id
  limit least(greatest(p_limit, 1), 200) offset greatest(p_offset, 0);
$$;

-- ---------------------------------------------------------------------------
-- 7. Subject rights: export and erasure
-- ---------------------------------------------------------------------------
create or replace function public.export_patient_data(p_patient_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_practice uuid; v_result jsonb;
begin
  select practice_id into v_practice from public.patients where id = p_patient_id;
  if v_practice is null or not public.has_practice_permission(v_practice, 'patients.export') then
    raise exception 'patient not found or no permission' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'exported_at', now(),
    'patient', (select to_jsonb(p) - 'search_text' from public.patients p where p.id = p_patient_id),
    'contacts', coalesce((select jsonb_agg(to_jsonb(c) - 'normalised_value' order by c.created_at) from public.patient_contacts c where c.patient_id = p_patient_id), '[]'),
    'preferences', (select to_jsonb(pp) from public.patient_preferences pp where pp.patient_id = p_patient_id),
    'external_ids', coalesce((select jsonb_agg(to_jsonb(x)) from public.patient_external_ids x where x.patient_id = p_patient_id), '[]'),
    'consent_records', coalesce((select jsonb_agg(to_jsonb(cr) order by cr.recorded_at) from public.consent_records cr where cr.patient_id = p_patient_id), '[]'),
    'leads', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('activities',
              coalesce((select jsonb_agg(to_jsonb(la) order by la.created_at) from public.lead_activities la where la.lead_id = l.id), '[]')) order by l.created_at)
              from public.leads l where l.patient_id = p_patient_id), '[]'),
    'tasks', coalesce((select jsonb_agg(to_jsonb(t) order by t.created_at) from public.follow_up_tasks t where t.patient_id = p_patient_id), '[]'),
    'appointment_requests', coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at) from public.appointment_requests a where a.patient_id = p_patient_id), '[]'),
    'conversations', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'created_at', c.created_at,
              'messages', coalesce((select jsonb_agg(jsonb_build_object('at', m.created_at, 'direction', m.direction, 'from', m.sender_type, 'body', m.body, 'status', m.status) order by m.created_at)
                                     from public.messages m where m.conversation_id = c.id), '[]'),
              'handovers', coalesce((select jsonb_agg(jsonb_build_object('at', h.created_at, 'reason', h.reason, 'status', h.status) order by h.created_at)
                                      from public.handoffs h where h.conversation_id = c.id), '[]')))
              from public.conversations c where c.patient_id = p_patient_id), '[]')
  ) into v_result;

  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (v_practice, auth.uid(), public.audit_actor_type(), 'patient.export', 'patient', p_patient_id, '{}'::jsonb);
  return v_result;
end $$;

-- Erasure removes the patient and everything that hangs off them (cascade), plus raw webhook
-- payloads and queued jobs that mention them. The audit log keeps an entry (ids and a reason only).
create or replace function public.erase_patient(p_patient_id uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_practice uuid; v_wa text; v_convs uuid[]; v_msgs uuid[]; v_events integer := 0; v_jobs integer := 0;
begin
  select practice_id, wa_id into v_practice, v_wa from public.patients where id = p_patient_id;
  if v_practice is null or not public.has_practice_permission(v_practice, 'patients.delete') then
    raise exception 'patient not found or no permission' using errcode = '42501';
  end if;
  if p_reason not in ('patient_request', 'retention_expired', 'duplicate', 'other') then
    raise exception 'invalid reason' using errcode = '22023';
  end if;

  select coalesce(array_agg(id), '{}') into v_convs from public.conversations where patient_id = p_patient_id;
  select coalesce(array_agg(id), '{}') into v_msgs from public.messages where conversation_id = any (v_convs);

  if v_wa is not null then
    delete from public.webhook_events where practice_id = v_practice and payload::text like '%' || v_wa || '%';
    get diagnostics v_events = row_count;
  end if;
  delete from public.jobs
   where practice_id = v_practice
     and ((payload ->> 'message_id') = any (array(select x::text from unnest(v_msgs) x))
          or (payload ->> 'conversation_id') = any (array(select x::text from unnest(v_convs) x)));
  get diagnostics v_jobs = row_count;

  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (v_practice, auth.uid(), public.audit_actor_type(), 'patient.erase', 'patient', p_patient_id,
          jsonb_build_object('reason', p_reason, 'conversations', cardinality(v_convs), 'messages', cardinality(v_msgs)));

  delete from public.patients where id = p_patient_id;
  return jsonb_build_object('erased', true, 'conversations', cardinality(v_convs), 'messages', cardinality(v_msgs),
                            'webhook_events', v_events, 'jobs', v_jobs);
end $$;

-- ---------------------------------------------------------------------------
-- 8. Messaging functions updated for patients
-- ---------------------------------------------------------------------------
-- Inbound WhatsApp: find the patient by WhatsApp number; failing that, attach the number to the ONE
-- existing patient who already has it as a phone/mobile contact (so a known patient is never
-- duplicated); several candidates or none -> a new enquiry patient (and a lead) is created.
create or replace function public.ingest_inbound_message(
  p_practice_id uuid,
  p_event_id text,
  p_wa_id text,
  p_profile_name text,
  p_wa_message_id text,
  p_message_type text,
  p_body text,
  p_sent_at timestamptz,
  p_payload jsonb
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_rows integer;
  v_patient uuid;
  v_created boolean := false;
  v_candidates uuid[];
  v_conversation uuid;
  v_message uuid;
  v_job uuid;
  v_ts timestamptz := least(coalesce(p_sent_at, now()), now());  -- never trust future timestamps
  v_preview text := left(coalesce(nullif(btrim(p_body), ''), '[' || p_message_type || ']'), 120);
begin
  -- 1. Event-level dedupe. The unique (source, event_id) index is the arbiter.
  insert into public.webhook_events (source, event_id, practice_id, payload)
  values ('whatsapp', p_event_id, p_practice_id, p_payload)
  on conflict (source, event_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('duplicate', true);
  end if;

  -- 2. Patient (one per practice per WhatsApp number). Keep the first name we learned.
  select id into v_patient from public.patients where practice_id = p_practice_id and wa_id = p_wa_id;

  if v_patient is null then
    select array_agg(distinct c.patient_id) into v_candidates
      from public.patient_contacts c
      join public.patients p on p.id = c.patient_id and p.practice_id = c.practice_id
     where c.practice_id = p_practice_id and c.kind in ('mobile', 'phone') and c.normalised_value = p_wa_id
       and p.wa_id is null and p.status <> 'archived';
    if coalesce(array_length(v_candidates, 1), 0) = 1 then
      v_patient := v_candidates[1];
      update public.patients set wa_id = p_wa_id, name = coalesce(name, nullif(btrim(p_profile_name), '')) where id = v_patient;
    end if;
  end if;

  if v_patient is null then
    insert into public.patients (practice_id, wa_id, name, source, status)
    values (p_practice_id, p_wa_id, nullif(btrim(p_profile_name), ''), 'whatsapp', 'enquiry')
    on conflict (practice_id, wa_id) do update set name = coalesce(public.patients.name, excluded.name)
    returning id, (xmax = 0) into v_patient, v_created;
    if v_created then
      insert into public.patient_contacts (practice_id, patient_id, kind, value, is_primary, source)
      values (p_practice_id, v_patient, 'mobile', '+' || p_wa_id, true, 'whatsapp')
      on conflict do nothing;
      insert into public.leads (practice_id, patient_id, source, status)
      values (p_practice_id, v_patient, 'whatsapp', 'new');
    end if;
  end if;

  -- 3. Conversation (one WhatsApp thread per patient).
  insert into public.conversations (practice_id, patient_id)
  values (p_practice_id, v_patient)
  on conflict (practice_id, patient_id) do update set updated_at = now()
  returning id into v_conversation;

  -- 4. The message itself. A second guard against duplicates, on WhatsApp's own id.
  --    created_at is OUR arrival time (the column default), not WhatsApp's timestamp. WhatsApp's
  --    has whole-second resolution, so within one second a patient's next message could sort
  --    before our previous reply and give the AI the conversation in the wrong order.
  insert into public.messages
    (practice_id, conversation_id, direction, sender_type, wa_message_id, message_type, body, status)
  values
    (p_practice_id, v_conversation, 'inbound', 'customer', p_wa_message_id, p_message_type,
     coalesce(p_body, ''), 'received')
  on conflict (practice_id, wa_message_id) where wa_message_id is not null do nothing
  returning id into v_message;

  if v_message is null then
    return jsonb_build_object('duplicate', true);
  end if;

  -- 5. Conversation summary used by the inbox and the 24-hour service window.
  update public.conversations
     set last_inbound_at = greatest(coalesce(last_inbound_at, v_ts), v_ts),
         last_message_at = greatest(coalesce(last_message_at, v_ts), v_ts),
         last_message_preview = v_preview,
         unread_count = unread_count + 1,
         status = 'open'
   where id = v_conversation;

  -- 6. Queue background processing (deduplicated by message id).
  insert into public.jobs (practice_id, type, payload, dedupe_key)
  values (p_practice_id, 'process_inbound_message',
          jsonb_build_object('message_id', v_message, 'conversation_id', v_conversation),
          'inbound:' || v_message)
  on conflict (dedupe_key) do nothing
  returning id into v_job;

  return jsonb_build_object(
    'duplicate', false,
    'patient_id', v_patient,
    'patient_created', v_created,
    'conversation_id', v_conversation,
    'message_id', v_message,
    'job_id', v_job
  );
end $$;

-- apply_ai_decision: as before, plus the staff work it creates. A handover or an appointment request
-- becomes a follow-up task (idempotent through its dedupe key) and the patient's open enquiry gets an
-- activity. Audit rows written while it runs are attributed to the assistant.
create or replace function public.apply_ai_decision(
  p_practice_id uuid,
  p_conversation_id uuid,
  p_in_reply_to uuid,
  p_body text,
  p_ai_meta jsonb,
  p_collected_fields jsonb,
  p_handoff_reason text,
  p_handoff_details text,
  p_appointment jsonb,
  p_pause_ai boolean default true
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_patient uuid; v_wa_id text; v_queued jsonb; v_handoff uuid; v_appointment uuid; v_service uuid; v_name text;
  v_lead uuid; v_service_name text;
begin
  perform set_config('clinicmate.actor', 'ai', true);

  select c.patient_id, pt.wa_id into v_patient, v_wa_id
    from public.conversations c join public.patients pt on pt.id = c.patient_id
   where c.id = p_conversation_id and c.practice_id = p_practice_id;
  if v_patient is null then
    raise exception 'conversation not found for this practice' using errcode = 'P0002';
  end if;

  v_queued := public.queue_outbound_message(p_practice_id, p_conversation_id, p_body, 'ai', p_in_reply_to, null, p_ai_meta);
  if (v_queued ->> 'duplicate')::boolean then
    return jsonb_build_object('duplicate', true, 'message_id', v_queued ->> 'message_id');
  end if;

  if p_collected_fields is not null then
    update public.conversations set collected_fields = p_collected_fields where id = p_conversation_id;
  end if;

  if p_handoff_reason is not null then
    insert into public.handoffs (practice_id, conversation_id, reason, details)
    values (p_practice_id, p_conversation_id, p_handoff_reason, left(p_handoff_details, 1000))
    on conflict (conversation_id) where status = 'open' do nothing
    returning id into v_handoff;

    if p_pause_ai then
      update public.conversations set ai_paused = true, ai_paused_reason = p_handoff_reason where id = p_conversation_id;
    end if;

    if v_handoff is not null then
      insert into public.follow_up_tasks (practice_id, patient_id, title, kind, priority, dedupe_key)
      values (p_practice_id, v_patient, 'Reply to patient: ' || replace(p_handoff_reason, '_', ' '), 'handover',
              case when p_handoff_reason = 'urgent_clinical' then 'high' else 'normal' end, 'handoff:' || v_handoff)
      on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
    end if;
  end if;

  if p_appointment is not null then
    v_name := nullif(btrim(p_appointment ->> 'customer_name'), '');
    v_service_name := p_appointment ->> 'service_name';
    select id into v_service from public.services
     where id = nullif(p_appointment ->> 'service_id', '')::uuid and practice_id = p_practice_id;

    insert into public.appointment_requests
      (practice_id, patient_id, conversation_id, customer_name, whatsapp_number, service_id, service_name,
       preferred_date, preferred_time, notes, status)
    values
      (p_practice_id, v_patient, p_conversation_id, v_name, v_wa_id, v_service, v_service_name,
       (p_appointment ->> 'preferred_date')::date, p_appointment ->> 'preferred_time',
       nullif(btrim(p_appointment ->> 'notes'), ''), 'PENDING')
    returning id into v_appointment;

    update public.patients set name = coalesce(name, v_name) where id = v_patient;
    update public.conversations
       set collected_fields = case when v_name is not null then jsonb_build_object('customer_name', v_name) else '{}'::jsonb end
     where id = p_conversation_id;

    insert into public.follow_up_tasks (practice_id, patient_id, title, kind, dedupe_key)
    values (p_practice_id, v_patient, 'Confirm appointment request: ' || v_service_name, 'appointment_request', 'appt:' || v_appointment)
    on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;

    select id into v_lead from public.leads
     where patient_id = v_patient and status in ('new', 'contacted', 'awaiting_patient')
     order by created_at desc limit 1;
    if v_lead is not null then
      insert into public.lead_activities (practice_id, lead_id, kind, body)
      values (p_practice_id, v_lead, 'appointment_request', 'Requested: ' || v_service_name);
      update public.leads set interest = coalesce(interest, left(v_service_name, 200)) where id = v_lead;
    end if;
  end if;

  return jsonb_build_object(
    'duplicate', false, 'message_id', v_queued ->> 'message_id', 'job_id', v_queued ->> 'job_id',
    'handoff_id', v_handoff, 'appointment_id', v_appointment
  );
end $$;

-- Retention: stale conversations are purged per practice. Patients are only removed when they were
-- created by an inbound WhatsApp enquiry and nothing else refers to them: patients added by staff,
-- imported or synchronised are the practice's records and are never deleted by this job.
create or replace function public.purge_expired_data()
returns jsonb
language plpgsql security invoker set search_path = public as $$
declare
  v_conversations integer;
  v_events integer;
  v_jobs integer;
begin
  with gone as (
    delete from public.conversations c
    using public.practice_settings s
    where s.practice_id = c.practice_id
      and coalesce(c.last_message_at, c.created_at) < now() - make_interval(days => s.data_retention_days)
    returning 1
  ) select count(*) into v_conversations from gone;

  delete from public.patients p
  where p.source = 'whatsapp' and p.status = 'enquiry'
    and not exists (select 1 from public.conversations c where c.patient_id = p.id)
    and not exists (select 1 from public.appointment_requests a where a.patient_id = p.id)
    and not exists (select 1 from public.follow_up_tasks t where t.patient_id = p.id and t.status = 'open')
    and not exists (select 1 from public.leads l where l.patient_id = p.id and l.status in ('new', 'contacted', 'awaiting_patient'))
    and not exists (select 1 from public.consent_records cr where cr.patient_id = p.id and cr.status = 'granted');

  with gone as (
    delete from public.webhook_events where received_at < now() - interval '30 days' returning 1
  ) select count(*) into v_events from gone;

  with gone as (
    delete from public.jobs
    where status in ('completed', 'dead') and updated_at < now() - interval '30 days' returning 1
  ) select count(*) into v_jobs from gone;

  return jsonb_build_object('conversations', v_conversations, 'webhook_events', v_events, 'jobs', v_jobs);
end $$;

-- ---------------------------------------------------------------------------
-- 9. Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.normalise_phone(text) from public, anon;
revoke execute on function public.upsert_patient_from_payload(uuid, jsonb, uuid) from public, anon;
revoke execute on function public.resolve_patient_match_review(uuid, text, uuid) from public, anon;
revoke execute on function public.record_consent(uuid, text, text, text, text, text) from public, anon;
revoke execute on function public.consent_status(uuid, text, text) from public, anon;
revoke execute on function public.patient_consent_overview(uuid) from public, anon;
revoke execute on function public.search_patients(uuid, text, text, integer, integer) from public, anon;
revoke execute on function public.patient_timeline(uuid, integer, integer) from public, anon;
revoke execute on function public.record_audit_event(uuid, text, text, uuid, jsonb) from public, anon;
revoke execute on function public.export_patient_data(uuid) from public, anon;
revoke execute on function public.erase_patient(uuid, text) from public, anon;
grant execute on function public.normalise_phone(text) to authenticated;
grant execute on function public.upsert_patient_from_payload(uuid, jsonb, uuid) to authenticated;
grant execute on function public.resolve_patient_match_review(uuid, text, uuid) to authenticated;
grant execute on function public.record_consent(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.consent_status(uuid, text, text) to authenticated;
grant execute on function public.patient_consent_overview(uuid) to authenticated;
grant execute on function public.search_patients(uuid, text, text, integer, integer) to authenticated;
grant execute on function public.patient_timeline(uuid, integer, integer) to authenticated;
grant execute on function public.record_audit_event(uuid, text, text, uuid, jsonb) to authenticated;
grant execute on function public.export_patient_data(uuid) to authenticated;
grant execute on function public.erase_patient(uuid, text) to authenticated;

-- Trigger functions are never called directly.
revoke execute on function public.patient_contacts_before() from public, anon, authenticated;
revoke execute on function public.patients_before() from public, anon, authenticated;
revoke execute on function public.set_created_by() from public, anon, authenticated;
revoke execute on function public.follow_up_tasks_before() from public, anon, authenticated;
revoke execute on function public.leads_before() from public, anon, authenticated;
revoke execute on function public.check_assignee_access() from public, anon, authenticated;
revoke execute on function public.consent_apply_suppression() from public, anon, authenticated;
revoke execute on function public.audit_row_change() from public, anon, authenticated;
revoke execute on function public.audit_logs_immutable() from public, anon, authenticated;
revoke execute on function public.audit_actor_type() from public, anon;
grant execute on function public.audit_actor_type() to authenticated;

-- The messaging functions stay service-role only (privileges are kept by create or replace).
revoke execute on function public.ingest_inbound_message(uuid, text, text, text, text, text, text, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb, boolean) from public, anon, authenticated;
revoke execute on function public.purge_expired_data() from public, anon, authenticated;
