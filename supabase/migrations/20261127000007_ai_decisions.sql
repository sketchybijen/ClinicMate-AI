-- Applies the outcome of one AI receptionist turn in a single transaction (service role only).
--
-- The AI never touches the database. Application code validates its answer, then calls this
-- function, which in ONE transaction:
--   1. queues the reply (idempotent per inbound message, so a retried job cannot answer twice),
--   2. saves the appointment details gathered so far,
--   3. opens a handover and pauses the AI when one is required,
--   4. creates a PENDING appointment request when all required details are present.
-- If step 1 finds the reply already exists, nothing else runs, so retries never create
-- duplicate handovers or appointment requests.

create or replace function public.apply_ai_decision(
  p_salon_id uuid,
  p_conversation_id uuid,
  p_in_reply_to uuid,
  p_body text,
  p_ai_meta jsonb,
  p_collected_fields jsonb,
  p_handoff_reason text,
  p_handoff_details text,
  p_appointment jsonb
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_customer uuid;
  v_wa_id text;
  v_queued jsonb;
  v_handoff uuid;
  v_appointment uuid;
  v_service uuid;
  v_name text;
begin
  select c.customer_id, cu.wa_id into v_customer, v_wa_id
    from public.conversations c join public.customers cu on cu.id = c.customer_id
   where c.id = p_conversation_id and c.salon_id = p_salon_id;
  if v_customer is null then
    raise exception 'conversation not found for this salon' using errcode = 'P0002';
  end if;

  -- 1. Queue the reply. A duplicate means this turn was already applied: stop here.
  v_queued := public.queue_outbound_message(p_salon_id, p_conversation_id, p_body, 'ai', p_in_reply_to, null, p_ai_meta);
  if (v_queued ->> 'duplicate')::boolean then
    return jsonb_build_object('duplicate', true, 'message_id', v_queued ->> 'message_id');
  end if;

  -- 2. Remember what has been collected so far for the next turn.
  if p_collected_fields is not null then
    update public.conversations set collected_fields = p_collected_fields where id = p_conversation_id;
  end if;

  -- 3. Handover: one open case per conversation; the AI stays paused until staff resume it.
  if p_handoff_reason is not null then
    insert into public.handoffs (salon_id, conversation_id, reason, details)
    values (p_salon_id, p_conversation_id, p_handoff_reason, left(p_handoff_details, 1000))
    on conflict (conversation_id) where status = 'open' do nothing
    returning id into v_handoff;

    update public.conversations
       set ai_paused = true, ai_paused_reason = p_handoff_reason
     where id = p_conversation_id;
  end if;

  -- 4. Appointment request. Always PENDING: only salon staff can confirm.
  if p_appointment is not null then
    v_name := nullif(btrim(p_appointment ->> 'customer_name'), '');
    select id into v_service from public.services
     where id = nullif(p_appointment ->> 'service_id', '')::uuid and salon_id = p_salon_id;

    insert into public.appointment_requests
      (salon_id, customer_id, conversation_id, customer_name, whatsapp_number, service_id, service_name,
       preferred_date, preferred_time, notes, status)
    values
      (p_salon_id, v_customer, p_conversation_id, v_name, v_wa_id, v_service, p_appointment ->> 'service_name',
       (p_appointment ->> 'preferred_date')::date, p_appointment ->> 'preferred_time',
       nullif(btrim(p_appointment ->> 'notes'), ''), 'PENDING')
    returning id into v_appointment;

    update public.customers set name = coalesce(name, v_name) where id = v_customer;
    -- Start fresh for any later request.
    update public.conversations set collected_fields = '{}'::jsonb where id = p_conversation_id;
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'message_id', v_queued ->> 'message_id',
    'job_id', v_queued ->> 'job_id',
    'handoff_id', v_handoff,
    'appointment_id', v_appointment
  );
end $$;

revoke execute on function public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb)
  from public, anon, authenticated;
