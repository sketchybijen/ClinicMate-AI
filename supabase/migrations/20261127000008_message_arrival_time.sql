-- Message ordering fix for ingest_inbound_message (replaces the migration-5 version).
--
-- Problem: inbound messages used WhatsApp's own timestamp for created_at. WhatsApp's has
-- whole-second resolution, while our replies use a precise clock, so within the same second a
-- customer's next message could sort BEFORE our previous reply. The AI would then be shown the
-- conversation in the wrong order.
--
-- Fix: created_at is now OUR arrival time (the column default). WhatsApp's timestamp is still kept
-- in webhook_events.payload, and still feeds last_inbound_at for the 24-hour window.
--
-- This is a new migration, not an edit of migration 5, because migration 5 may already be applied.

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
  --    created_at is OUR arrival time (the column default), not WhatsApp's timestamp. WhatsApp's
  --    has whole-second resolution, so within one second a customer's next message could sort
  --    before our previous reply and give the AI the conversation in the wrong order.
  insert into public.messages
    (salon_id, conversation_id, direction, sender_type, wa_message_id, message_type, body, status)
  values
    (p_salon_id, v_conversation, 'inbound', 'customer', p_wa_message_id, p_message_type,
     coalesce(p_body, ''), 'received')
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

revoke execute on function public.ingest_inbound_message(uuid, text, text, text, text, text, text, timestamptz, jsonb)
  from public, anon, authenticated;
