-- Knowledge Centre: draft/published knowledge, new content types, better retrieval, and
-- non-pausing handovers.
--
-- DESIGN (no duplicated tables)
--   * Existing tables keep the LIVE (published) content: services, faqs, salons, salon_settings.
--   * A row's `status` says whether it has ever been published. `draft` (jsonb) holds pending
--     edits to a published row, or to the salon-level business/policy fields.
--   * The AI reads only status = 'published' rows and their live columns. Staff edit drafts only.
--   * publish_knowledge() promotes drafts atomically; discard_knowledge_drafts() throws them away.
--   * Browser sessions can no longer update live columns directly (column grants are revoked),
--     so there is no way around the draft step. Rows inserted by a signed-in user are forced to
--     'draft' by a trigger; rows inserted by the server (service role) keep the default.

-- ---------------------------------------------------------------------------
-- 1. Settings: new policy fields, draft slot, publish bookkeeping
-- ---------------------------------------------------------------------------
alter table public.salon_settings
  add column late_arrival_policy text check (late_arrival_policy is null or char_length(late_arrival_policy) <= 2000),
  add column refund_policy text check (refund_policy is null or char_length(refund_policy) <= 2000),
  add column payment_methods text check (payment_methods is null or char_length(payment_methods) <= 1000),
  add column appointment_preparation text check (appointment_preparation is null or char_length(appointment_preparation) <= 2000),
  add column parking_directions text check (parking_directions is null or char_length(parking_directions) <= 2000),
  -- { "business": { name, address_line1, ..., opening_hours }, "policies": { cancellation_policy, ... } }
  add column draft jsonb,
  add column knowledge_version integer not null default 0,
  add column knowledge_published_at timestamptz,
  add column knowledge_published_by uuid references public.users (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 2. Services and FAQs: status, draft, extra fields, better search vectors
-- ---------------------------------------------------------------------------
alter table public.services
  add column keywords text check (keywords is null or char_length(keywords) <= 300),
  add column additional_info text check (additional_info is null or char_length(additional_info) <= 1000),
  add column status text not null default 'published' check (status in ('draft', 'published')),
  add column draft jsonb,
  add column published_at timestamptz;
update public.services set published_at = created_at;   -- everything that exists today counts as published

alter table public.faqs
  add column keywords text check (keywords is null or char_length(keywords) <= 300),
  add column status text not null default 'published' check (status in ('draft', 'published')),
  add column draft jsonb,
  add column published_at timestamptz;
update public.faqs set published_at = created_at;

-- Rebuild the generated search vectors so they include keywords ("also known as") and weight the
-- most important text higher. Dropping a column drops its index; recreate it.
alter table public.services drop column search;
alter table public.services add column search tsvector generated always as (
  setweight(to_tsvector('english', coalesce(name, '') || ' ' || coalesce(keywords, '')), 'A') ||
  setweight(to_tsvector('english', coalesce(category, '')), 'B') ||
  setweight(to_tsvector('english', coalesce(description, '') || ' ' || coalesce(additional_info, '')), 'C')
) stored;
create index services_search_idx on public.services using gin (search);

alter table public.faqs drop column search;
alter table public.faqs add column search tsvector generated always as (
  setweight(to_tsvector('english', coalesce(question, '') || ' ' || coalesce(keywords, '')), 'A') ||
  setweight(to_tsvector('english', coalesce(answer, '')), 'C')
) stored;
create index faqs_search_idx on public.faqs using gin (search);

-- ---------------------------------------------------------------------------
-- 3. Custom information: the owner's own notes, promotions and special instructions
-- ---------------------------------------------------------------------------
create table public.knowledge_entries (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons (id) on delete cascade,
  kind text not null default 'info' check (kind in ('info', 'promotion', 'instruction')),
  title text not null check (char_length(title) between 1 and 150),
  body text not null check (char_length(body) between 1 and 2000),
  keywords text check (keywords is null or char_length(keywords) <= 300),
  expires_on date,                       -- promotions can stop being offered automatically
  is_active boolean not null default true,
  sort_order integer not null default 0,
  status text not null default 'published' check (status in ('draft', 'published')),
  draft jsonb,
  published_at timestamptz,
  search tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '') || ' ' || coalesce(keywords, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'C')
  ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index knowledge_entries_salon_idx on public.knowledge_entries (salon_id, status, is_active);
create index knowledge_entries_search_idx on public.knowledge_entries using gin (search);
create trigger knowledge_entries_updated_at before update on public.knowledge_entries
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Rows created by a signed-in user always start as unpublished drafts.
--    auth.uid() is null for the server (service role), whose inserts keep the default.
-- ---------------------------------------------------------------------------
create or replace function public.force_draft_for_users()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null then
    new.status := 'draft';
    new.published_at := null;
    new.draft := null;
  end if;
  return new;
end $$;

create trigger services_force_draft before insert on public.services for each row execute function public.force_draft_for_users();
create trigger faqs_force_draft before insert on public.faqs for each row execute function public.force_draft_for_users();
create trigger knowledge_entries_force_draft before insert on public.knowledge_entries for each row execute function public.force_draft_for_users();

-- ---------------------------------------------------------------------------
-- 5. RLS and grants. Browser sessions may create rows and write the `draft` column only.
--    Live columns are no longer directly updatable by users.
-- ---------------------------------------------------------------------------
alter table public.knowledge_entries enable row level security;

create policy knowledge_entries_select on public.knowledge_entries for select to authenticated
  using (public.is_salon_member(salon_id));
create policy knowledge_entries_insert on public.knowledge_entries for insert to authenticated
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));
create policy knowledge_entries_update on public.knowledge_entries for update to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']))
  with check (public.has_salon_role(salon_id, array['owner', 'admin']));
create policy knowledge_entries_delete on public.knowledge_entries for delete to authenticated
  using (public.has_salon_role(salon_id, array['owner', 'admin']));

revoke all on public.knowledge_entries from anon, authenticated;
grant select on public.knowledge_entries to authenticated;
grant insert (salon_id, kind, title, body, keywords, expires_on, is_active, sort_order) on public.knowledge_entries to authenticated;
grant update (draft) on public.knowledge_entries to authenticated;
grant delete on public.knowledge_entries to authenticated;

revoke update on public.services from authenticated;
revoke insert on public.services from authenticated;
grant insert (salon_id, name, category, description, price_cents, price_is_from, duration_minutes, additional_info, keywords, is_active, sort_order)
  on public.services to authenticated;
grant update (draft) on public.services to authenticated;

revoke update on public.faqs from authenticated;
revoke insert on public.faqs from authenticated;
grant insert (salon_id, question, answer, keywords, is_active, sort_order) on public.faqs to authenticated;
grant update (draft) on public.faqs to authenticated;

-- Knowledge-bearing columns of salons and salon_settings move behind the draft step as well.
-- Non-knowledge columns (category, timezone, currency, AI switch, notifications, retention) stay directly editable.
revoke update on public.salons from authenticated;
grant update (category, timezone, currency) on public.salons to authenticated;

revoke update on public.salon_settings from authenticated;
grant update (ai_enabled, notification_emails, notify_on_handoff, notify_on_appointment_request, data_retention_days, draft)
  on public.salon_settings to authenticated;

-- ---------------------------------------------------------------------------
-- 6. publish_knowledge: validate-by-constraint and promote every pending change atomically.
--    SECURITY DEFINER because users cannot write live columns; the role check is inside.
--    Any CHECK violation (negative price, over-long text, bad postcode/phone) aborts the whole
--    publish and leaves everything unchanged.
-- ---------------------------------------------------------------------------
create or replace function public.publish_knowledge(p_salon_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_services integer; v_faqs integer; v_entries integer; v_settings boolean := false; v_version integer;
  d jsonb; b jsonb; p jsonb;
begin
  if not public.has_salon_role(p_salon_id, array['owner', 'admin']) then
    raise exception 'only the owner or an admin can publish' using errcode = '42501';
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
  where s.salon_id = p_salon_id and (s.status = 'draft' or s.draft is not null);
  get diagnostics v_services = row_count;

  update public.faqs f set
    question = case when f.draft ? 'question' then f.draft ->> 'question' else f.question end,
    answer = case when f.draft ? 'answer' then f.draft ->> 'answer' else f.answer end,
    keywords = case when f.draft ? 'keywords' then nullif(f.draft ->> 'keywords', '') else f.keywords end,
    is_active = case when f.draft ? 'is_active' then (f.draft ->> 'is_active')::boolean else f.is_active end,
    sort_order = case when f.draft ? 'sort_order' then (f.draft ->> 'sort_order')::integer else f.sort_order end,
    status = 'published', draft = null, published_at = now()
  where f.salon_id = p_salon_id and (f.status = 'draft' or f.draft is not null);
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
  where e.salon_id = p_salon_id and (e.status = 'draft' or e.draft is not null);
  get diagnostics v_entries = row_count;

  select draft into d from public.salon_settings where salon_id = p_salon_id for update;
  if d is not null then
    b := coalesce(d -> 'business', '{}'::jsonb);
    p := coalesce(d -> 'policies', '{}'::jsonb);
    update public.salons s set
      name = case when b ? 'name' then b ->> 'name' else s.name end,
      address_line1 = case when b ? 'address_line1' then nullif(b ->> 'address_line1', '') else s.address_line1 end,
      address_line2 = case when b ? 'address_line2' then nullif(b ->> 'address_line2', '') else s.address_line2 end,
      city = case when b ? 'city' then nullif(b ->> 'city', '') else s.city end,
      postcode = case when b ? 'postcode' then nullif(b ->> 'postcode', '') else s.postcode end,
      phone = case when b ? 'phone' then nullif(b ->> 'phone', '') else s.phone end,
      email = case when b ? 'email' then nullif(b ->> 'email', '') else s.email end,
      website = case when b ? 'website' then nullif(b ->> 'website', '') else s.website end,
      opening_hours = case when b ? 'opening_hours' then b -> 'opening_hours' else s.opening_hours end
    where s.id = p_salon_id;

    update public.salon_settings st set
      cancellation_policy = case when p ? 'cancellation_policy' then nullif(p ->> 'cancellation_policy', '') else st.cancellation_policy end,
      deposit_policy = case when p ? 'deposit_policy' then nullif(p ->> 'deposit_policy', '') else st.deposit_policy end,
      late_arrival_policy = case when p ? 'late_arrival_policy' then nullif(p ->> 'late_arrival_policy', '') else st.late_arrival_policy end,
      refund_policy = case when p ? 'refund_policy' then nullif(p ->> 'refund_policy', '') else st.refund_policy end,
      payment_methods = case when p ? 'payment_methods' then nullif(p ->> 'payment_methods', '') else st.payment_methods end,
      appointment_preparation = case when p ? 'appointment_preparation' then nullif(p ->> 'appointment_preparation', '') else st.appointment_preparation end,
      booking_instructions = case when p ? 'booking_instructions' then nullif(p ->> 'booking_instructions', '') else st.booking_instructions end,
      greeting_message = case when p ? 'greeting_message' then nullif(p ->> 'greeting_message', '') else st.greeting_message end,
      parking_directions = case when b ? 'parking_directions' then nullif(b ->> 'parking_directions', '') else st.parking_directions end
    where st.salon_id = p_salon_id;
    v_settings := true;
  end if;

  update public.salon_settings
     set draft = null, knowledge_version = knowledge_version + 1,
         knowledge_published_at = now(), knowledge_published_by = auth.uid()
   where salon_id = p_salon_id
   returning knowledge_version into v_version;

  return jsonb_build_object('services', v_services, 'faqs', v_faqs, 'entries', v_entries, 'business_and_policies', v_settings, 'version', v_version);
end $$;

-- Throw away every unpublished change: never-published rows are deleted, pending edits cleared.
create or replace function public.discard_knowledge_drafts(p_salon_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_s integer; v_f integer; v_e integer;
begin
  if not public.has_salon_role(p_salon_id, array['owner', 'admin']) then
    raise exception 'only the owner or an admin can discard changes' using errcode = '42501';
  end if;
  delete from public.services where salon_id = p_salon_id and status = 'draft';
  get diagnostics v_s = row_count;
  delete from public.faqs where salon_id = p_salon_id and status = 'draft';
  get diagnostics v_f = row_count;
  delete from public.knowledge_entries where salon_id = p_salon_id and status = 'draft';
  get diagnostics v_e = row_count;
  update public.services set draft = null where salon_id = p_salon_id and draft is not null;
  update public.faqs set draft = null where salon_id = p_salon_id and draft is not null;
  update public.knowledge_entries set draft = null where salon_id = p_salon_id and draft is not null;
  update public.salon_settings set draft = null where salon_id = p_salon_id;
  return jsonb_build_object('removed_services', v_s, 'removed_faqs', v_f, 'removed_entries', v_e);
end $$;

revoke execute on function public.publish_knowledge(uuid) from public, anon;
revoke execute on function public.discard_knowledge_drafts(uuid) from public, anon;
grant execute on function public.publish_knowledge(uuid) to authenticated;
grant execute on function public.discard_knowledge_drafts(uuid) to authenticated;
revoke execute on function public.force_draft_for_users() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. search_knowledge: ranked retrieval over PUBLISHED knowledge only.
--    The old search_faqs required EVERY word to match (websearch_to_tsquery), so natural questions
--    almost never matched. This ORs the terms (the app passes stems plus synonyms), so any
--    overlap matches and ts_rank orders the results.
--    Terms are validated against ^[a-z0-9]{2,30}$ before use, so nothing can be injected into the query.
-- ---------------------------------------------------------------------------
create or replace function public.search_knowledge(p_salon_id uuid, p_terms text[], p_limit integer default 6)
returns table (kind text, id uuid, rank real)
language sql stable security invoker set search_path = public as $$
  with terms as (
    select string_agg(quote_literal(t), ' | ') as expr
    from (select distinct lower(t) as t from unnest(p_terms) as t where t ~* '^[a-z0-9]{2,30}$') x
  ), q as (
    select to_tsquery('english', expr) as tsq from terms where expr is not null
  ), hits as (
    select 'service'::text as kind, s.id, ts_rank_cd(s.search, q.tsq) as rank from public.services s, q
      where s.salon_id = p_salon_id and s.status = 'published' and s.is_active and s.search @@ q.tsq
    union all
    select 'faq', f.id, ts_rank_cd(f.search, q.tsq) from public.faqs f, q
      where f.salon_id = p_salon_id and f.status = 'published' and f.is_active and f.search @@ q.tsq
    union all
    select 'entry', e.id, ts_rank_cd(e.search, q.tsq) from public.knowledge_entries e, q
      where e.salon_id = p_salon_id and e.status = 'published' and e.is_active
        and (e.expires_on is null or e.expires_on >= current_date) and e.search @@ q.tsq
  )
  select kind, id, rank from hits order by rank desc limit greatest(p_limit, 1) * 3;
$$;
revoke execute on function public.search_knowledge(uuid, text[], integer) from public, anon;
grant execute on function public.search_knowledge(uuid, text[], integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. apply_ai_decision v2:
--    * p_pause_ai: sensitive handovers pause the AI; an "I don't have that information" handover
--      does NOT, so one unanswered question no longer silences the receptionist.
--    * After a request is saved the customer's name is kept, so a second request in the same
--      conversation does not ask for it again.
-- ---------------------------------------------------------------------------
drop function if exists public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb);

create or replace function public.apply_ai_decision(
  p_salon_id uuid,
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
   where c.id = p_conversation_id and c.salon_id = p_salon_id;
  if v_customer is null then
    raise exception 'conversation not found for this salon' using errcode = 'P0002';
  end if;

  v_queued := public.queue_outbound_message(p_salon_id, p_conversation_id, p_body, 'ai', p_in_reply_to, null, p_ai_meta);
  if (v_queued ->> 'duplicate')::boolean then
    return jsonb_build_object('duplicate', true, 'message_id', v_queued ->> 'message_id');
  end if;

  if p_collected_fields is not null then
    update public.conversations set collected_fields = p_collected_fields where id = p_conversation_id;
  end if;

  if p_handoff_reason is not null then
    insert into public.handoffs (salon_id, conversation_id, reason, details)
    values (p_salon_id, p_conversation_id, p_handoff_reason, left(p_handoff_details, 1000))
    on conflict (conversation_id) where status = 'open' do nothing
    returning id into v_handoff;

    if p_pause_ai then
      update public.conversations set ai_paused = true, ai_paused_reason = p_handoff_reason where id = p_conversation_id;
    end if;
  end if;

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
    update public.conversations
       set collected_fields = case when v_name is not null then jsonb_build_object('customer_name', v_name) else '{}'::jsonb end
     where id = p_conversation_id;
  end if;

  return jsonb_build_object(
    'duplicate', false, 'message_id', v_queued ->> 'message_id', 'job_id', v_queued ->> 'job_id',
    'handoff_id', v_handoff, 'appointment_id', v_appointment
  );
end $$;

revoke execute on function public.apply_ai_decision(uuid, uuid, uuid, text, jsonb, jsonb, text, text, jsonb, boolean)
  from public, anon, authenticated;
