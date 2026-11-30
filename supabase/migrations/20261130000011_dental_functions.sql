-- Dental functions: everything that referenced salon_id / salons is recreated under practice
-- naming (parameter names change, so each old function is dropped first), plus the new onboarding
-- and team-management functions.
--
-- Behavioural changes beyond renaming:
--   * create_salon_with_owner  -> create_organisation_with_practice (organisation + practice +
--     primary location + settings + owner membership in one transaction).
--   * create_practice          -> an organisation owner adds another practice to the group.
--   * add_practice_member      -> a manager adds an existing account to a practice with a role.
--   * publish_knowledge        -> requires 'knowledge.publish'; business details are published to
--     the practice's PRIMARY location (name stays on the practice).
--   * discard_knowledge_drafts -> requires 'knowledge.edit'.

drop function if exists public.create_salon_with_owner(text, text, text, text, text, text, text, jsonb, text);
drop function if exists public.ingest_inbound_message(uuid, text, text, text, text, text, text, timestamptz, jsonb);
drop function if exists public.record_message_status(uuid, text, text, text, jsonb);
drop function if exists public.queue_outbound_message(uuid, uuid, text, text, uuid, uuid, jsonb);
drop function if exists public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb, boolean);
drop function if exists public.search_knowledge(uuid, text[], integer);
drop function if exists public.publish_knowledge(uuid);
drop function if exists public.discard_knowledge_drafts(uuid);
drop function if exists public.search_faqs(uuid, text, integer);
drop function if exists public.dashboard_summary(uuid);
drop function if exists public.purge_expired_data();

-- ---------------------------------------------------------------------------
-- Onboarding: organisation + practice + primary location + settings + owner membership.
-- Runs as definer because ordinary users have no INSERT rights on these tables.
-- The caller's identity comes from auth.uid(), never from a parameter. A user who already has
-- any membership cannot create another organisation this way (use create_practice instead).
-- ---------------------------------------------------------------------------
create or replace function public.create_organisation_with_practice(
  p_organisation_name text,
  p_practice_name text,
  p_address_line1 text default null,
  p_address_line2 text default null,
  p_city text default null,
  p_postcode text default null,
  p_phone text default null,
  p_opening_hours jsonb default '{}'::jsonb,
  p_owner_name text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_org uuid;
  v_practice uuid;
  v_location uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from public.organisation_members where user_id = v_user)
     or exists (select 1 from public.practice_members where user_id = v_user) then
    raise exception 'this account already belongs to an organisation' using errcode = '23505';
  end if;

  insert into public.organisations (name) values (coalesce(nullif(btrim(p_organisation_name), ''), p_practice_name))
  returning id into v_org;
  insert into public.practices (organisation_id, name) values (v_org, p_practice_name)
  returning id into v_practice;
  insert into public.locations (practice_id, name, is_primary, address_line1, address_line2, city, postcode, phone, opening_hours)
  values (v_practice, p_practice_name, true, p_address_line1, p_address_line2, p_city, p_postcode, p_phone,
          coalesce(p_opening_hours, '{}'::jsonb))
  returning id into v_location;
  insert into public.practice_settings (practice_id) values (v_practice);
  insert into public.organisation_members (organisation_id, user_id, role) values (v_org, v_user, 'organisation_owner');

  if p_owner_name is not null then
    update public.users set full_name = p_owner_name where id = v_user;
  end if;
  return jsonb_build_object('organisation_id', v_org, 'practice_id', v_practice, 'location_id', v_location);
end $$;

-- ---------------------------------------------------------------------------
-- An organisation owner adds another practice (with its primary location) to the group.
-- ---------------------------------------------------------------------------
create or replace function public.create_practice(
  p_organisation_id uuid,
  p_practice_name text,
  p_address_line1 text default null,
  p_address_line2 text default null,
  p_city text default null,
  p_postcode text default null,
  p_phone text default null,
  p_opening_hours jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_practice uuid;
  v_location uuid;
begin
  if not public.has_organisation_permission(p_organisation_id, 'organisation.manage') then
    raise exception 'only an organisation owner can add a practice' using errcode = '42501';
  end if;
  insert into public.practices (organisation_id, name) values (p_organisation_id, p_practice_name)
  returning id into v_practice;
  insert into public.locations (practice_id, name, is_primary, address_line1, address_line2, city, postcode, phone, opening_hours)
  values (v_practice, p_practice_name, true, p_address_line1, p_address_line2, p_city, p_postcode, p_phone,
          coalesce(p_opening_hours, '{}'::jsonb))
  returning id into v_location;
  insert into public.practice_settings (practice_id) values (v_practice);
  return jsonb_build_object('practice_id', v_practice, 'location_id', v_location);
end $$;

-- ---------------------------------------------------------------------------
-- Add an EXISTING account to a practice. There is no invitation email yet (a later phase), so the
-- person must already have signed up. The caller needs 'members.manage' on the practice.
-- Location restriction: pass location ids to limit the member to those locations (every id must
-- belong to this practice, enforced by the composite foreign key); null or empty means all.
-- ---------------------------------------------------------------------------
create or replace function public.add_practice_member(
  p_practice_id uuid,
  p_email text,
  p_role text,
  p_location_ids uuid[] default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
  v_member uuid;
  v_restricted boolean := coalesce(array_length(p_location_ids, 1), 0) > 0;
  v_loc uuid;
begin
  if not public.has_practice_permission(p_practice_id, 'members.manage') then
    raise exception 'you do not have permission to manage this team' using errcode = '42501';
  end if;
  if p_role not in ('practice_manager', 'dentist', 'receptionist', 'admin_staff') then
    raise exception 'invalid role %', p_role using errcode = '22023';
  end if;
  if v_restricted and p_role = 'practice_manager' then
    raise exception 'a practice manager has access to every location' using errcode = '22023';
  end if;

  select id into v_user from public.users where lower(email) = lower(btrim(p_email));
  if v_user is null then
    raise exception 'no account found for that email; ask them to sign up first' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.organisation_members om
             join public.practices p on p.organisation_id = om.organisation_id
             where p.id = p_practice_id and om.user_id = v_user) then
    raise exception 'that person already owns this organisation' using errcode = '23505';
  end if;

  insert into public.practice_members (practice_id, user_id, role, all_locations)
  values (p_practice_id, v_user, p_role, not v_restricted)
  returning id into v_member;

  if v_restricted then
    foreach v_loc in array p_location_ids loop
      insert into public.practice_member_locations (practice_id, member_id, location_id)
      values (p_practice_id, v_member, v_loc);
    end loop;
  end if;
  return v_member;
end $$;

-- ---------------------------------------------------------------------------
-- Existing functions, recreated under practice naming
-- ---------------------------------------------------------------------------
-- ingest_inbound_message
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
  v_customer uuid;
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

  -- 2. Customer (one per practice per WhatsApp number). Keep the first name we learned.
  insert into public.customers (practice_id, wa_id, name)
  values (p_practice_id, p_wa_id, nullif(btrim(p_profile_name), ''))
  on conflict (practice_id, wa_id)
    do update set name = coalesce(public.customers.name, excluded.name)
  returning id into v_customer;

  -- 3. Conversation (one WhatsApp thread per customer).
  insert into public.conversations (practice_id, customer_id)
  values (p_practice_id, v_customer)
  on conflict (practice_id, customer_id) do update set updated_at = now()
  returning id into v_conversation;

  -- 4. The message itself. A second guard against duplicates, on WhatsApp's own id.
  --    created_at is OUR arrival time (the column default), not WhatsApp's timestamp. WhatsApp's
  --    has whole-second resolution, so within one second a customer's next message could sort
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
    'customer_id', v_customer,
    'conversation_id', v_conversation,
    'message_id', v_message,
    'job_id', v_job
  );
end $$;

-- record_message_status
create or replace function public.record_message_status(
  p_practice_id uuid,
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

  insert into public.webhook_events (source, event_id, practice_id, payload)
  values ('whatsapp', p_wa_message_id || ':' || p_status, p_practice_id, p_payload)
  on conflict (source, event_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('duplicate', true, 'updated', 0);
  end if;

  if p_status = 'failed' then
    update public.messages
       set status = 'failed', error = left(coalesce(p_error, 'Delivery failed'), 500)
     where practice_id = p_practice_id and wa_message_id = p_wa_message_id
       and direction = 'outbound' and status in ('queued', 'sent');
  else
    update public.messages m
       set status = p_status
     where m.practice_id = p_practice_id and m.wa_message_id = p_wa_message_id
       and m.direction = 'outbound'
       and (case m.status when 'queued' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 else 4 end)
         < (case p_status when 'sent' then 1 when 'delivered' then 2 else 3 end);
  end if;
  get diagnostics v_updated = row_count;
  return jsonb_build_object('duplicate', false, 'updated', v_updated);
end $$;

-- queue_outbound_message
create or replace function public.queue_outbound_message(
  p_practice_id uuid,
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
  -- The conversation must belong to the practice the caller says it does.
  if not exists (select 1 from public.conversations where id = p_conversation_id and practice_id = p_practice_id) then
    raise exception 'conversation not found for this practice' using errcode = 'P0002';
  end if;

  insert into public.messages
    (practice_id, conversation_id, direction, sender_type, body, status, in_reply_to, sent_by, ai_meta)
  values
    (p_practice_id, p_conversation_id, 'outbound', p_sender_type, p_body, 'queued', p_in_reply_to, p_sent_by, p_ai_meta)
  on conflict (in_reply_to) where in_reply_to is not null and sender_type = 'ai' do nothing
  returning id into v_message;

  if v_message is null then
    select id into v_existing from public.messages
     where in_reply_to = p_in_reply_to and sender_type = 'ai';
    return jsonb_build_object('duplicate', true, 'message_id', v_existing);
  end if;

  insert into public.jobs (practice_id, type, payload, dedupe_key)
  values (p_practice_id, 'send_message', jsonb_build_object('message_id', v_message), 'send:' || v_message)
  returning id into v_job;

  update public.conversations
     set last_message_at = now(),
         last_message_preview = left(p_body, 120),
         unread_count = case when p_sender_type = 'staff' then 0 else unread_count end
   where id = p_conversation_id;

  return jsonb_build_object('duplicate', false, 'message_id', v_message, 'job_id', v_job);
end $$;

-- apply_ai_decision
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
  v_customer uuid; v_wa_id text; v_queued jsonb; v_handoff uuid; v_appointment uuid; v_service uuid; v_name text;
begin
  select c.customer_id, cu.wa_id into v_customer, v_wa_id
    from public.conversations c join public.customers cu on cu.id = c.customer_id
   where c.id = p_conversation_id and c.practice_id = p_practice_id;
  if v_customer is null then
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
  end if;

  if p_appointment is not null then
    v_name := nullif(btrim(p_appointment ->> 'customer_name'), '');
    select id into v_service from public.services
     where id = nullif(p_appointment ->> 'service_id', '')::uuid and practice_id = p_practice_id;

    insert into public.appointment_requests
      (practice_id, customer_id, conversation_id, customer_name, whatsapp_number, service_id, service_name,
       preferred_date, preferred_time, notes, status)
    values
      (p_practice_id, v_customer, p_conversation_id, v_name, v_wa_id, v_service, p_appointment ->> 'service_name',
       (p_appointment ->> 'preferred_date')::date, p_appointment ->> 'preferred_time',
       nullif(btrim(p_appointment ->> 'notes'), ''), 'PENDING')
    returning id into v_appointment;

    update public.customers set name = coalesce(name, v_name) where id = v_customer;
    update public.conversations
       set collected_fields = case when v_name is not null then jsonb_build_object('customer_name', v_name) else '{}'::jsonb end
     where id = p_conversation_id;
  end if;

  return jsonb_build_object(
    'duplicate', false, 'message_id', v_queued ->> 'message_id', 'job_id', v_queued ->> 'job_id',
    'handoff_id', v_handoff, 'appointment_id', v_appointment
  );
end $$;

-- search_knowledge
create or replace function public.search_knowledge(p_practice_id uuid, p_terms text[], p_limit integer default 6)
returns table (kind text, id uuid, rank real)
language sql stable security invoker set search_path = public as $$
  with terms as (
    select string_agg(quote_literal(t), ' | ') as expr
    from (select distinct lower(t) as t from unnest(p_terms) as t where t ~* '^[a-z0-9]{2,30}$') x
  ), q as (
    select to_tsquery('english', expr) as tsq from terms where expr is not null
  ), hits as (
    select 'service'::text as kind, s.id, ts_rank_cd(s.search, q.tsq) as rank from public.services s, q
      where s.practice_id = p_practice_id and s.status = 'published' and s.is_active and s.search @@ q.tsq
    union all
    select 'faq', f.id, ts_rank_cd(f.search, q.tsq) from public.faqs f, q
      where f.practice_id = p_practice_id and f.status = 'published' and f.is_active and f.search @@ q.tsq
    union all
    select 'entry', e.id, ts_rank_cd(e.search, q.tsq) from public.knowledge_entries e, q
      where e.practice_id = p_practice_id and e.status = 'published' and e.is_active
        and (e.expires_on is null or e.expires_on >= current_date) and e.search @@ q.tsq
  )
  select kind, id, rank from hits order by rank desc limit greatest(p_limit, 1) * 3;
$$;

-- publish_knowledge
create or replace function public.publish_knowledge(p_practice_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_services integer; v_faqs integer; v_entries integer; v_settings boolean := false; v_version integer;
  d jsonb; b jsonb; p jsonb;
begin
  if not public.has_practice_permission(p_practice_id, 'knowledge.publish') then
    raise exception 'you do not have permission to publish knowledge' using errcode = '42501';
  end if;

  update public.services s set
    name = case when s.draft ? 'name' then s.draft ->> 'name' else s.name end,
    category = case when s.draft ? 'category' then nullif(s.draft ->> 'category', '') else s.category end,
    description = case when s.draft ? 'description' then nullif(s.draft ->> 'description', '') else s.description end,
    price_cents = case when s.draft ? 'price_cents' then (s.draft ->> 'price_cents')::integer else s.price_cents end,
    price_is_from = case when s.draft ? 'price_is_from' then (s.draft ->> 'price_is_from')::boolean else s.price_is_from end,
    duration_minutes = case when s.draft ? 'duration_minutes' then (s.draft ->> 'duration_minutes')::integer else s.duration_minutes end,
    additional_info = case when s.draft ? 'additional_info' then nullif(s.draft ->> 'additional_info', '') else s.additional_info end,
    keywords = case when s.draft ? 'keywords' then nullif(s.draft ->> 'keywords', '') else s.keywords end,
    is_active = case when s.draft ? 'is_active' then (s.draft ->> 'is_active')::boolean else s.is_active end,
    sort_order = case when s.draft ? 'sort_order' then (s.draft ->> 'sort_order')::integer else s.sort_order end,
    status = 'published', draft = null, published_at = now()
  where s.practice_id = p_practice_id and (s.status = 'draft' or s.draft is not null);
  get diagnostics v_services = row_count;

  update public.faqs f set
    question = case when f.draft ? 'question' then f.draft ->> 'question' else f.question end,
    answer = case when f.draft ? 'answer' then f.draft ->> 'answer' else f.answer end,
    keywords = case when f.draft ? 'keywords' then nullif(f.draft ->> 'keywords', '') else f.keywords end,
    is_active = case when f.draft ? 'is_active' then (f.draft ->> 'is_active')::boolean else f.is_active end,
    sort_order = case when f.draft ? 'sort_order' then (f.draft ->> 'sort_order')::integer else f.sort_order end,
    status = 'published', draft = null, published_at = now()
  where f.practice_id = p_practice_id and (f.status = 'draft' or f.draft is not null);
  get diagnostics v_faqs = row_count;

  update public.knowledge_entries e set
    kind = case when e.draft ? 'kind' then e.draft ->> 'kind' else e.kind end,
    title = case when e.draft ? 'title' then e.draft ->> 'title' else e.title end,
    body = case when e.draft ? 'body' then e.draft ->> 'body' else e.body end,
    keywords = case when e.draft ? 'keywords' then nullif(e.draft ->> 'keywords', '') else e.keywords end,
    expires_on = case when e.draft ? 'expires_on' then nullif(e.draft ->> 'expires_on', '')::date else e.expires_on end,
    is_active = case when e.draft ? 'is_active' then (e.draft ->> 'is_active')::boolean else e.is_active end,
    sort_order = case when e.draft ? 'sort_order' then (e.draft ->> 'sort_order')::integer else e.sort_order end,
    status = 'published', draft = null, published_at = now()
  where e.practice_id = p_practice_id and (e.status = 'draft' or e.draft is not null);
  get diagnostics v_entries = row_count;

  select draft into d from public.practice_settings where practice_id = p_practice_id for update;
  if d is not null then
    b := coalesce(d -> 'business', '{}'::jsonb);
    p := coalesce(d -> 'policies', '{}'::jsonb);
    -- The practice name belongs to the practice; address, contact details and opening hours belong
    -- to its PRIMARY location. (Multi-location editing arrives with Knowledge Centre v2.)
    update public.practices s set
      name = case when b ? 'name' then b ->> 'name' else s.name end
    where s.id = p_practice_id;

    update public.locations l set
      address_line1 = case when b ? 'address_line1' then nullif(b ->> 'address_line1', '') else l.address_line1 end,
      address_line2 = case when b ? 'address_line2' then nullif(b ->> 'address_line2', '') else l.address_line2 end,
      city = case when b ? 'city' then nullif(b ->> 'city', '') else l.city end,
      postcode = case when b ? 'postcode' then nullif(b ->> 'postcode', '') else l.postcode end,
      phone = case when b ? 'phone' then nullif(b ->> 'phone', '') else l.phone end,
      email = case when b ? 'email' then nullif(b ->> 'email', '') else l.email end,
      website = case when b ? 'website' then nullif(b ->> 'website', '') else l.website end,
      opening_hours = case when b ? 'opening_hours' then b -> 'opening_hours' else l.opening_hours end
    where l.practice_id = p_practice_id and l.is_primary;

    update public.practice_settings st set
      cancellation_policy = case when p ? 'cancellation_policy' then nullif(p ->> 'cancellation_policy', '') else st.cancellation_policy end,
      deposit_policy = case when p ? 'deposit_policy' then nullif(p ->> 'deposit_policy', '') else st.deposit_policy end,
      late_arrival_policy = case when p ? 'late_arrival_policy' then nullif(p ->> 'late_arrival_policy', '') else st.late_arrival_policy end,
      refund_policy = case when p ? 'refund_policy' then nullif(p ->> 'refund_policy', '') else st.refund_policy end,
      payment_methods = case when p ? 'payment_methods' then nullif(p ->> 'payment_methods', '') else st.payment_methods end,
      appointment_preparation = case when p ? 'appointment_preparation' then nullif(p ->> 'appointment_preparation', '') else st.appointment_preparation end,
      booking_instructions = case when p ? 'booking_instructions' then nullif(p ->> 'booking_instructions', '') else st.booking_instructions end,
      greeting_message = case when p ? 'greeting_message' then nullif(p ->> 'greeting_message', '') else st.greeting_message end,
      parking_directions = case when b ? 'parking_directions' then nullif(b ->> 'parking_directions', '') else st.parking_directions end
    where st.practice_id = p_practice_id;
    v_settings := true;
  end if;

  update public.practice_settings
     set draft = null, knowledge_version = knowledge_version + 1,
         knowledge_published_at = now(), knowledge_published_by = auth.uid()
   where practice_id = p_practice_id
   returning knowledge_version into v_version;

  return jsonb_build_object('services', v_services, 'faqs', v_faqs, 'entries', v_entries, 'business_and_policies', v_settings, 'version', v_version);
end $$;

-- discard_knowledge_drafts
create or replace function public.discard_knowledge_drafts(p_practice_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_s integer; v_f integer; v_e integer;
begin
  if not public.has_practice_permission(p_practice_id, 'knowledge.edit') then
    raise exception 'you do not have permission to discard changes' using errcode = '42501';
  end if;
  delete from public.services where practice_id = p_practice_id and status = 'draft';
  get diagnostics v_s = row_count;
  delete from public.faqs where practice_id = p_practice_id and status = 'draft';
  get diagnostics v_f = row_count;
  delete from public.knowledge_entries where practice_id = p_practice_id and status = 'draft';
  get diagnostics v_e = row_count;
  update public.services set draft = null where practice_id = p_practice_id and draft is not null;
  update public.faqs set draft = null where practice_id = p_practice_id and draft is not null;
  update public.knowledge_entries set draft = null where practice_id = p_practice_id and draft is not null;
  update public.practice_settings set draft = null where practice_id = p_practice_id;
  return jsonb_build_object('removed_services', v_s, 'removed_faqs', v_f, 'removed_entries', v_e);
end $$;

-- search_faqs
create or replace function public.search_faqs(p_practice_id uuid, p_query text, p_limit integer default 5)
returns table (id uuid, question text, answer text, rank real)
language sql stable security invoker set search_path = public as $$
  select f.id, f.question, f.answer, ts_rank(f.search, q) as rank
  from public.faqs f, websearch_to_tsquery('english', p_query) q
  where f.practice_id = p_practice_id and f.is_active and f.search @@ q
  order by rank desc
  limit p_limit;
$$;

-- dashboard_summary
create or replace function public.dashboard_summary(p_practice_id uuid)
returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'total_enquiries', (select count(*) from public.conversations where practice_id = p_practice_id),
    'new_enquiries', (select count(*) from public.conversations
                       where practice_id = p_practice_id and created_at > now() - interval '7 days'),
    'unread_conversations', (select count(*) from public.conversations
                              where practice_id = p_practice_id and unread_count > 0),
    'pending_requests', (select count(*) from public.appointment_requests
                          where practice_id = p_practice_id and status = 'PENDING'),
    'open_handoffs', (select count(*) from public.handoffs
                       where practice_id = p_practice_id and status = 'open')
  );
$$;

-- purge_expired_data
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

  -- Customers with no remaining conversations or requests are personal data we no longer need.
  delete from public.customers cu
  where not exists (select 1 from public.conversations c where c.customer_id = cu.id)
    and not exists (select 1 from public.appointment_requests a where a.customer_id = cu.id);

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
-- Privileges. New functions are executable by anon by default on Supabase: close that, then open
-- only what each function needs.
--   signed-in users:  onboarding, team management, knowledge publishing, read helpers
--   service role only: messaging, AI decision and retention functions (they trust their caller)
-- ---------------------------------------------------------------------------
revoke execute on function public.create_organisation_with_practice(text, text, text, text, text, text, text, jsonb, text) from public, anon;
revoke execute on function public.create_practice(uuid, text, text, text, text, text, text, jsonb) from public, anon;
revoke execute on function public.add_practice_member(uuid, text, text, uuid[]) from public, anon;
grant execute on function public.create_organisation_with_practice(text, text, text, text, text, text, text, jsonb, text) to authenticated;
grant execute on function public.create_practice(uuid, text, text, text, text, text, text, jsonb) to authenticated;
grant execute on function public.add_practice_member(uuid, text, text, uuid[]) to authenticated;

revoke execute on function public.search_knowledge(uuid, text[], integer) from public, anon;
revoke execute on function public.search_faqs(uuid, text, integer) from public, anon;
revoke execute on function public.dashboard_summary(uuid) from public, anon;
grant execute on function public.search_knowledge(uuid, text[], integer) to authenticated;
grant execute on function public.search_faqs(uuid, text, integer) to authenticated;
grant execute on function public.dashboard_summary(uuid) to authenticated;

revoke execute on function public.publish_knowledge(uuid) from public, anon;
revoke execute on function public.discard_knowledge_drafts(uuid) from public, anon;
grant execute on function public.publish_knowledge(uuid) to authenticated;
grant execute on function public.discard_knowledge_drafts(uuid) to authenticated;

revoke execute on function public.ingest_inbound_message(uuid, text, text, text, text, text, text, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function public.record_message_status(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.queue_outbound_message(uuid, uuid, text, text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb, boolean) from public, anon, authenticated;
revoke execute on function public.purge_expired_data() from public, anon, authenticated;
