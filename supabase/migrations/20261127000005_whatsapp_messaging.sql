-- WhatsApp messaging functions (service role only).
--
-- Each function does its whole job in ONE transaction, so a crash or a concurrent
-- duplicate delivery can never leave a half-saved message behind:
--   ingest_inbound_message  webhook event + customer + conversation + message + job
--   record_message_status   delivery receipts (sent / delivered / read / failed)
--   queue_outbound_message  outbound message row + send job

alter table public.messages
  add column sent_by uuid references public.users (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Inbound message from the webhook.
-- Returns { duplicate: true } when this event/message was already processed.
-- ---------------------------------------------------------------------------
create or replace function public.ingest_inbound_message(
  p_salon_id uuid,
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
  v_customer uuid;
  v_conversation uuid;
  v_message uuid;
  v_job uuid;
  v_ts timestamptz := least(coalesce(p_sent_at, now()), now());  -- never trust future timestamps
  v_preview text := left(coalesce(nullif(btrim(p_body), ''), '[' || p_message_type || ']'), 120);
begin
  -- 1. Event-level dedupe. The unique (source, event_id) index is the arbiter.
  insert into public.webhook_events (source, event_id, salon_id, payload)
  values ('whatsapp', p_event_id, p_salon_id, p_payload)
  on conflict (source, event_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('duplicate', true);
  end if;

  -- 2. Customer (one per salon per WhatsApp number). Keep the first name we learned.
  insert into public.customers (salon_id, wa_id, name)
  values (p_salon_id, p_wa_id, nullif(btrim(p_profile_name), ''))
  on conflict (salon_id, wa_id)
    do update set name = coalesce(public.customers.name, excluded.name)
  returning id into v_customer;

  -- 3. Conversation (one WhatsApp thread per customer).
  insert into public.conversations (salon_id, customer_id)
  values (p_salon_id, v_customer)
  on conflict (salon_id, customer_id) do update set updated_at = now()
  returning id into v_conversation;

  -- 4. The message itself. A second guard against duplicates, on WhatsApp's own id.
  insert into public.messages
    (salon_id, conversation_id, direction, sender_type, wa_message_id, message_type, body, status, created_at)
  values
    (p_salon_id, v_conversation, 'inbound', 'customer', p_wa_message_id, p_message_type,
     coalesce(p_body, ''), 'received', v_ts)
  on conflict (salon_id, wa_message_id) where wa_message_id is not null do nothing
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
  insert into public.jobs (salon_id, type, payload, dedupe_key)
  values (p_salon_id, 'process_inbound_message',
          jsonb_build_object('message_id', v_message, 'conversation_id', v_conversation),
          'inbound:' || v_message)
  on conflict (dedupe_key) do nothing
  returning id into v_job;

  return jsonb_build_object(
    'duplicate', false,
    'customer_id', v_customer,
    'conversation_id', v_conversation,
    'message_id', v_message,
    'job_id', v_job
  );
end $$;

-- ---------------------------------------------------------------------------
-- Delivery receipt for an outbound message. Status only ever moves forward
-- (queued < sent < delivered < read); out-of-order receipts cannot regress it.
-- ---------------------------------------------------------------------------
create or replace function public.record_message_status(
  p_salon_id uuid,
  p_wa_message_id text,
  p_status text,
  p_error text,
  p_payload jsonb
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_rows integer;
  v_updated integer := 0;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then
    return jsonb_build_object('duplicate', false, 'updated', 0, 'ignored', true);
  end if;

  insert into public.webhook_events (source, event_id, salon_id, payload)
  values ('whatsapp', p_wa_message_id || ':' || p_status, p_salon_id, p_payload)
  on conflict (source, event_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('duplicate', true, 'updated', 0);
  end if;

  if p_status = 'failed' then
    update public.messages
       set status = 'failed', error = left(coalesce(p_error, 'Delivery failed'), 500)
     where salon_id = p_salon_id and wa_message_id = p_wa_message_id
       and direction = 'outbound' and status in ('queued', 'sent');
  else
    update public.messages m
       set status = p_status
     where m.salon_id = p_salon_id and m.wa_message_id = p_wa_message_id
       and m.direction = 'outbound'
       and (case m.status when 'queued' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else 4 end)
         < (case p_status when 'sent' then 1 when 'delivered' then 2 else 3 end);
  end if;
  get diagnostics v_updated = row_count;
  return jsonb_build_object('duplicate', false, 'updated', v_updated);
end $$;

-- ---------------------------------------------------------------------------
-- Queue an outbound message (AI reply, staff reply or system notice) plus its send job.
-- For AI replies p_in_reply_to makes this idempotent: a retried processing job gets the
-- existing message back instead of creating a second reply.
-- ---------------------------------------------------------------------------
create or replace function public.queue_outbound_message(
  p_salon_id uuid,
  p_conversation_id uuid,
  p_body text,
  p_sender_type text,
  p_in_reply_to uuid default null,
  p_sent_by uuid default null,
  p_ai_meta jsonb default null
) returns jsonb
language plpgsql set search_path = public as $$
declare
  v_message uuid;
  v_job uuid;
  v_existing uuid;
begin
  if p_sender_type not in ('ai', 'staff', 'system') then
    raise exception 'invalid sender_type %', p_sender_type using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 then
    raise exception 'message body is empty' using errcode = '22023';
  end if;
  -- The conversation must belong to the salon the caller says it does.
  if not exists (select 1 from public.conversations where id = p_conversation_id and salon_id = p_salon_id) then
    raise exception 'conversation not found for this salon' using errcode = 'P0002';
  end if;

  insert into public.messages
    (salon_id, conversation_id, direction, sender_type, body, status, in_reply_to, sent_by, ai_meta)
  values
    (p_salon_id, p_conversation_id, 'outbound', p_sender_type, p_body, 'queued', p_in_reply_to, p_sent_by, p_ai_meta)
  on conflict (in_reply_to) where in_reply_to is not null and sender_type = 'ai' do nothing
  returning id into v_message;

  if v_message is null then
    select id into v_existing from public.messages
     where in_reply_to = p_in_reply_to and sender_type = 'ai';
    return jsonb_build_object('duplicate', true, 'message_id', v_existing);
  end if;

  insert into public.jobs (salon_id, type, payload, dedupe_key)
  values (p_salon_id, 'send_message', jsonb_build_object('message_id', v_message), 'send:' || v_message)
  returning id into v_job;

  update public.conversations
     set last_message_at = now(),
         last_message_preview = left(p_body, 120),
         unread_count = case when p_sender_type = 'staff' then 0 else unread_count end
   where id = p_conversation_id;

  return jsonb_build_object('duplicate', false, 'message_id', v_message, 'job_id', v_job);
end $$;

-- Service role only: these trust their caller to have authenticated the source.
revoke execute on function public.ingest_inbound_message(uuid, text, text, text, text, text, text, timestamptz, jsonb)
  from public, anon, authenticated;
revoke execute on function public.record_message_status(uuid, text, text, text, jsonb)
  from public, anon, authenticated;
revoke execute on function public.queue_outbound_message(uuid, uuid, text, text, uuid, uuid, jsonb)
  from public, anon, authenticated;
