-- Phase 4: inbox functions.
--   * ingest_inbound_message: one conversation per patient PER CHANNEL (conflict target updated)
--   * ingest_inbound_email, record_email_status, assign_conversation, resolve_message_suggestion

-- ingest_inbound_message (recreated: only the conversation conflict target changed)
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
  on conflict (practice_id, patient_id, channel) do update set updated_at = now()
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

-- ---------------------------------------------------------------------------
-- Inbound EMAIL. Same guarantees as WhatsApp: event-level dedupe, one patient per address (an address
-- shared by several patients never guesses: a new enquiry is created), one conversation per patient
-- per channel, one job. Email is plain text only here (HTML is stripped by the caller).
-- ---------------------------------------------------------------------------
create or replace function public.ingest_inbound_email(
  p_practice_id uuid,
  p_event_id text,
  p_from_email text,
  p_from_name text,
  p_subject text,
  p_message_id text,
  p_body text,
  p_sent_at timestamptz,
  p_payload jsonb
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_rows integer;
  v_email text := lower(btrim(p_from_email));
  v_patient uuid;
  v_created boolean := false;
  v_candidates uuid[];
  v_conversation uuid;
  v_message uuid;
  v_job uuid;
  v_ts timestamptz := least(coalesce(p_sent_at, now()), now());
  v_subject text := left(nullif(btrim(coalesce(p_subject, '')), ''), 300);
  v_preview text := left(coalesce(nullif(btrim(p_body), ''), '[no text]'), 120);
begin
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid sender address' using errcode = '22023';
  end if;
  if p_message_id is null or btrim(p_message_id) = '' then
    raise exception 'message id is required' using errcode = '22023';
  end if;

  insert into public.webhook_events (source, event_id, practice_id, payload)
  values ('email', p_event_id, p_practice_id, p_payload)
  on conflict (source, event_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('duplicate', true);
  end if;

  select array_agg(distinct c.patient_id) into v_candidates
    from public.patient_contacts c
    join public.patients p on p.id = c.patient_id and p.practice_id = c.practice_id
   where c.practice_id = p_practice_id and c.kind = 'email' and c.normalised_value = v_email and p.status <> 'archived';
  if coalesce(array_length(v_candidates, 1), 0) = 1 then
    v_patient := v_candidates[1];
    update public.patient_contacts set invalid_at = null, invalid_reason = null
     where patient_id = v_patient and kind = 'email' and normalised_value = v_email and invalid_at is not null;   -- they wrote to us: the address works
  else
    insert into public.patients (practice_id, name, source, status)
    values (p_practice_id, nullif(btrim(p_from_name), ''), 'email', 'enquiry')
    returning id into v_patient;
    v_created := true;
    insert into public.patient_contacts (practice_id, patient_id, kind, value, is_primary, source)
    values (p_practice_id, v_patient, 'email', v_email, true, 'email');
    insert into public.leads (practice_id, patient_id, source, status)
    values (p_practice_id, v_patient, 'email', 'new');
  end if;

  insert into public.conversations (practice_id, patient_id, channel, subject)
  values (p_practice_id, v_patient, 'email', v_subject)
  on conflict (practice_id, patient_id, channel)
    do update set updated_at = now(), subject = coalesce(public.conversations.subject, excluded.subject)
  returning id into v_conversation;

  insert into public.messages
    (practice_id, conversation_id, direction, sender_type, email_message_id, message_type, body, status)
  values (p_practice_id, v_conversation, 'inbound', 'customer', left(btrim(p_message_id), 300), 'email', coalesce(left(p_body, 20000), ''), 'received')
  on conflict (practice_id, email_message_id) where email_message_id is not null do nothing
  returning id into v_message;
  if v_message is null then
    return jsonb_build_object('duplicate', true);
  end if;

  update public.conversations
     set last_message_at = greatest(coalesce(last_message_at, v_ts), v_ts),
         last_inbound_at = greatest(coalesce(last_inbound_at, v_ts), v_ts),
         last_message_preview = v_preview,
         unread_count = unread_count + 1,
         status = 'open'
   where id = v_conversation;

  insert into public.jobs (practice_id, type, payload, dedupe_key)
  values (p_practice_id, 'process_inbound_message', jsonb_build_object('message_id', v_message, 'conversation_id', v_conversation), 'inbound:' || v_message)
  on conflict (dedupe_key) do nothing
  returning id into v_job;

  return jsonb_build_object('duplicate', false, 'patient_id', v_patient, 'patient_created', v_created,
                            'conversation_id', v_conversation, 'message_id', v_message, 'job_id', v_job);
end $$;

-- ---------------------------------------------------------------------------
-- Delivery outcome of an outbound email. A bounce marks the address invalid; a spam complaint
-- withdraws email consent (marketing, reminders, recall and service messages) and raises a task for staff.
-- Status only moves forward; duplicate events are ignored.
-- ---------------------------------------------------------------------------
create or replace function public.record_email_status(
  p_practice_id uuid, p_email_message_id text, p_status text, p_recipient text, p_error text, p_payload jsonb
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_rows integer; v_updated integer := 0; v_patient uuid; v_message uuid; v_recipient text := lower(btrim(coalesce(p_recipient, '')));
begin
  if p_status not in ('delivered', 'bounced', 'complained', 'failed') then
    return jsonb_build_object('duplicate', false, 'updated', 0, 'ignored', true);
  end if;
  insert into public.webhook_events (source, event_id, practice_id, payload)
  values ('email', p_email_message_id || ':' || p_status, p_practice_id, p_payload)
  on conflict (source, event_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('duplicate', true, 'updated', 0);
  end if;

  update public.messages m
     set status = p_status, error = case when p_status = 'delivered' then m.error else left(coalesce(p_error, p_status), 500) end
   where m.practice_id = p_practice_id and m.email_message_id = p_email_message_id and m.direction = 'outbound'
     and m.status in ('queued', 'sent', 'delivered')
     and (p_status <> 'delivered' or m.status in ('queued', 'sent'))
  returning m.id into v_message;
  get diagnostics v_updated = row_count;
  if v_message is null then
    return jsonb_build_object('duplicate', false, 'updated', 0);
  end if;

  select c.patient_id into v_patient from public.messages m join public.conversations c on c.id = m.conversation_id where m.id = v_message;

  if p_status = 'bounced' and v_recipient <> '' then
    update public.patient_contacts set invalid_at = now(), invalid_reason = left(coalesce(p_error, 'bounced'), 200)
     where patient_id = v_patient and kind = 'email' and normalised_value = v_recipient;
  elsif p_status = 'complained' then
    insert into public.consent_records (practice_id, patient_id, purpose, channel, status, source, evidence)
    select p_practice_id, v_patient, x.purpose, 'email', 'withdrawn', 'system', 'Reported our email as spam'
      from (values ('marketing'), ('reminders'), ('recall'), ('service_messages')) as x(purpose);
    insert into public.follow_up_tasks (practice_id, patient_id, title, kind, priority, dedupe_key)
    values (p_practice_id, v_patient, 'Patient reported our email as spam: do not email without checking', 'other', 'high', 'spam:' || v_message)
    on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
  end if;
  return jsonb_build_object('duplicate', false, 'updated', v_updated);
end $$;

-- ---------------------------------------------------------------------------
-- Assignment. The assignee must be able to work in the practice; unassign with null.
-- ---------------------------------------------------------------------------
create or replace function public.assign_conversation(p_conversation_id uuid, p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_practice uuid;
begin
  select practice_id into v_practice from public.conversations where id = p_conversation_id;
  if v_practice is null or not public.has_practice_permission(v_practice, 'conversations.manage') then
    raise exception 'conversation not found or no permission' using errcode = '42501';
  end if;
  if p_user_id is not null
     and not exists (select 1 from public.practice_members m where m.practice_id = v_practice and m.user_id = p_user_id and m.status = 'active')
     and not exists (select 1 from public.practices p join public.organisation_members om on om.organisation_id = p.organisation_id
                      where p.id = v_practice and om.user_id = p_user_id) then
    raise exception 'the assignee has no access to this practice' using errcode = '23514';
  end if;
  update public.conversations
     set assigned_to = p_user_id, assigned_at = case when p_user_id is null then null else now() end
   where id = p_conversation_id;
  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (v_practice, auth.uid(), 'user', 'conversation.assign', 'conversation', p_conversation_id,
          jsonb_build_object('assigned', p_user_id is not null, 'assigned_to', p_user_id));
  return jsonb_build_object('assigned_to', p_user_id);
end $$;

-- A person decides what to do with a drafted reply (the text itself is sent through the normal reply path).
create or replace function public.resolve_message_suggestion(p_id uuid, p_status text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_practice uuid;
begin
  if p_status not in ('used', 'dismissed') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  select practice_id into v_practice from public.message_suggestions where id = p_id and status = 'pending';
  if v_practice is null or not public.has_practice_permission(v_practice, 'conversations.reply') then
    raise exception 'suggestion not found or no permission' using errcode = '42501';
  end if;
  update public.message_suggestions set status = p_status, resolved_by = auth.uid(), resolved_at = now() where id = p_id;
  return jsonb_build_object('status', p_status);
end $$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.ingest_inbound_email(uuid, text, text, text, text, text, text, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function public.record_email_status(uuid, text, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.assign_conversation(uuid, uuid) from public, anon;
revoke execute on function public.resolve_message_suggestion(uuid, text) from public, anon;
grant execute on function public.assign_conversation(uuid, uuid) to authenticated;
grant execute on function public.resolve_message_suggestion(uuid, text) to authenticated;
revoke execute on function public.ingest_inbound_message(uuid, text, text, text, text, text, text, timestamptz, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- apply_ai_decision v3: p_as_suggestion saves the drafted reply for a person instead of queueing it
-- (used for email, which the assistant never sends by itself). Everything else is unchanged.
-- ---------------------------------------------------------------------------
drop function public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb, boolean);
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
  p_pause_ai boolean default true,
  p_as_suggestion boolean default false
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_patient uuid; v_wa_id text; v_queued jsonb; v_handoff uuid; v_appointment uuid; v_service uuid; v_name text;
  v_lead uuid; v_service_name text; v_suggestion uuid;
begin
  perform set_config('clinicmate.actor', 'ai', true);

  select c.patient_id, pt.wa_id into v_patient, v_wa_id
    from public.conversations c join public.patients pt on pt.id = c.patient_id
   where c.id = p_conversation_id and c.practice_id = p_practice_id;
  if v_patient is null then
    raise exception 'conversation not found for this practice' using errcode = 'P0002';
  end if;

  if p_as_suggestion then
    -- Email: the assistant only DRAFTS. A person reviews and sends it; nothing is queued for delivery.
    insert into public.message_suggestions (practice_id, conversation_id, in_reply_to, body, meta)
    values (p_practice_id, p_conversation_id, p_in_reply_to, p_body, p_ai_meta)
    on conflict (in_reply_to) do nothing
    returning id into v_suggestion;
    if v_suggestion is null then
      return jsonb_build_object('duplicate', true);
    end if;
    v_queued := jsonb_build_object('message_id', null, 'job_id', null);
  else
    v_queued := public.queue_outbound_message(p_practice_id, p_conversation_id, p_body, 'ai', p_in_reply_to, null, p_ai_meta);
    if (v_queued ->> 'duplicate')::boolean then
      return jsonb_build_object('duplicate', true, 'message_id', v_queued ->> 'message_id');
    end if;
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
    'handoff_id', v_handoff, 'appointment_id', v_appointment, 'suggestion_id', v_suggestion
  );
end $$;
revoke execute on function public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb, boolean, boolean) from public, anon, authenticated;
