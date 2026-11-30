-- Phase 3: Knowledge Centre v2 (schema, data migration, RLS, grants).
--
--   * knowledge_categories (reference data) and knowledge_items: ONE scoped, versioned table for
--     FAQs, policies, aftercare, preparation, payment options, promotions, clinicians, practice and
--     location information. Scope: organisation-shared (practice_id null), practice, or location.
--     A narrower item can OVERRIDE a broader one (explicitly, or by sharing a "slot").
--   * Existing faqs, knowledge_entries and the policy columns of practice_settings are migrated into
--     knowledge_items and dropped. services stays (structured, priced) and gains the same controls.
--   * Lifecycle: draft -> published -> archived. Effective and expiry dates. AI visibility switch.
--     Created-by / updated-by. A version snapshot is written on every publish (knowledge_versions).
--   * Clinical categories (aftercare, preparation, treatments) are QUOTE-ONLY: the assistant repeats
--     the published wording and adds nothing, and only once a clinician has reviewed it
--     (new permission knowledge.clinical_review).
--   * Location details (address, phone, hours) are now drafted and published like everything else,
--     for EVERY location (Phase 1 only allowed the primary location to change, through publish).
--
-- Functions (publish, discard, retrieval) are in migration 15.

-- ---------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('knowledge.clinical_review', 'Confirm that clinical wording (aftercare, preparation, treatment descriptions) is accurate before the assistant may use it');
-- Clinicians review clinical wording; a manager who is not a clinician does not. Organisation owners may.
insert into public.role_permissions (role, permission) values
  ('organisation_owner', 'knowledge.clinical_review'),
  ('dentist', 'knowledge.clinical_review');

-- ---------------------------------------------------------------------------
-- 2. Categories
-- ---------------------------------------------------------------------------
create table public.knowledge_categories (
  key text primary key,
  label text not null,
  description text not null,
  -- answer: the assistant may use the content to answer administrative questions.
  -- quote_only: clinical wording. The assistant repeats it exactly and adds nothing, and only after review.
  ai_handling text not null check (ai_handling in ('answer', 'quote_only')),
  sort_order integer not null default 0
);
insert into public.knowledge_categories (key, label, description, ai_handling, sort_order) values
  ('practice_information',     'Practice information',        'Who you are, how to get in touch, how booking works, greeting.', 'answer', 1),
  ('opening_hours_locations',  'Opening hours and locations', 'Hours notices, directions, parking, access for each site.', 'answer', 2),
  ('treatments',               'Treatments',                  'Plain descriptions of the treatments you offer. Clinical wording: quoted exactly, after clinician review.', 'quote_only', 3),
  ('services',                 'Services',                    'What the practice offers administratively (new patient registration, referrals, emergency slots).', 'answer', 4),
  ('pricing',                  'Pricing',                     'Fee notes that are not a single price (estimates, what a fee includes). Priced items live under Services and prices.', 'answer', 5),
  ('clinicians',               'Clinicians',                  'The team: names, roles, which sites they work at.', 'answer', 6),
  ('faqs',                     'FAQs',                        'Common questions and their answers.', 'answer', 7),
  ('policies',                 'Policies',                    'Cancellation, deposits, late arrival, refunds, complaints.', 'answer', 8),
  ('aftercare',                'Aftercare',                   'Instructions after a treatment. Clinical wording: quoted exactly, after clinician review.', 'quote_only', 9),
  ('preparation',              'Preparation instructions',    'What to do or bring before an appointment. Clinical wording: quoted exactly, after clinician review.', 'quote_only', 10),
  ('payment_options',          'Payment options',             'Accepted payment methods, plans, finance, membership.', 'answer', 11),
  ('promotions',               'Promotions',                  'Offers. The assistant only mentions offers listed here.', 'answer', 12);

-- ---------------------------------------------------------------------------
-- 3. knowledge_items
-- ---------------------------------------------------------------------------
create table public.knowledge_items (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  -- Scope: null practice = shared across the whole organisation; location = override for one site.
  practice_id uuid references public.practices (id) on delete cascade,
  location_id uuid,
  category text not null references public.knowledge_categories (key),
  -- A named single-value item ("cancellation_policy"): at most one live item per slot and scope,
  -- and a narrower scope with the same slot overrides the broader one.
  slot text check (slot is null or slot ~ '^[a-z][a-z0-9_]{1,49}$'),
  overrides_item_id uuid references public.knowledge_items (id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 300),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  keywords text check (keywords is null or char_length(keywords) <= 300),
  -- Structured extras for a category (e.g. a clinician's role and sites). Never clinical content.
  data jsonb not null default '{}'::jsonb check (pg_column_size(data) <= 4096),
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  draft jsonb,
  effective_from date,
  expires_on date,
  -- false = staff-only. The assistant never sees it.
  ai_visible boolean not null default true,
  sort_order integer not null default 0,
  version_no integer not null default 0,
  published_at timestamptz,
  published_by uuid references public.users (id) on delete set null,
  -- Clinical (quote-only) wording must be reviewed by a clinician before the assistant uses it.
  clinically_reviewed_by uuid references public.users (id) on delete set null,
  clinically_reviewed_on date,
  created_by uuid references public.users (id) on delete set null,
  updated_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (
    setweight(to_tsvector('english', coalesce(title, '') || ' ' || coalesce(keywords, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'C')
  ) stored,
  foreign key (practice_id, location_id) references public.locations (practice_id, id) on delete cascade,
  constraint knowledge_items_location_needs_practice check (location_id is null or practice_id is not null),
  constraint knowledge_items_dates check (effective_from is null or expires_on is null or effective_from <= expires_on)
);
-- One live item per slot per scope (archived items do not count).
create unique index knowledge_items_slot_per_scope on public.knowledge_items
  (organisation_id, coalesce(practice_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid), slot)
  where slot is not null and status <> 'archived';
create index knowledge_items_practice_idx on public.knowledge_items (practice_id, status, category);
create index knowledge_items_org_idx on public.knowledge_items (organisation_id, status) where practice_id is null;
create index knowledge_items_search_idx on public.knowledge_items using gin (search);
create trigger knowledge_items_updated_at before update on public.knowledge_items
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Version history. One snapshot per publish per entity; append-only.
-- ---------------------------------------------------------------------------
create table public.knowledge_versions (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  practice_id uuid references public.practices (id) on delete cascade,
  entity_type text not null check (entity_type in ('item', 'service', 'location')),
  entity_id uuid not null,
  version_no integer not null check (version_no >= 1),
  snapshot jsonb not null,
  change_note text check (change_note is null or char_length(change_note) <= 300),
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (entity_type, entity_id, version_no)
);
create index knowledge_versions_entity_idx on public.knowledge_versions (entity_type, entity_id, version_no desc);

-- A log of publishing events (what went live, when, by whom, why).
create table public.knowledge_publications (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  practice_id uuid references public.practices (id) on delete cascade,
  version_no integer not null,
  note text check (note is null or char_length(note) <= 300),
  counts jsonb not null default '{}'::jsonb,
  published_by uuid references public.users (id) on delete set null,
  published_at timestamptz not null default now()
);
create index knowledge_publications_idx on public.knowledge_publications (organisation_id, practice_id, published_at desc);

-- ---------------------------------------------------------------------------
-- 5. services gain the same controls (scope = practice, optional location override)
-- ---------------------------------------------------------------------------
alter table public.services drop constraint services_status_check;
alter table public.services
  add constraint services_status_check check (status in ('draft', 'published', 'archived')),
  add column location_id uuid,
  add column overrides_service_id uuid references public.services (id) on delete set null,
  add column effective_from date,
  add column expires_on date,
  add column ai_visible boolean not null default true,
  add column version_no integer not null default 0,
  add column created_by uuid references public.users (id) on delete set null,
  add column updated_by uuid references public.users (id) on delete set null,
  add constraint services_dates check (effective_from is null or expires_on is null or effective_from <= expires_on),
  add foreign key (practice_id, location_id) references public.locations (practice_id, id) on delete cascade;
update public.services set version_no = 1 where status = 'published';

-- ---------------------------------------------------------------------------
-- 6. locations: drafts for every location (content changes only through publish)
-- ---------------------------------------------------------------------------
alter table public.locations
  add column draft jsonb,
  add column version_no integer not null default 0,
  add column published_at timestamptz;
update public.locations set version_no = 1, published_at = created_at;
-- practice_settings.draft now only holds { "name": ... } (a pending practice name)

-- ---------------------------------------------------------------------------
-- 7. Migrate existing content into knowledge_items
-- ---------------------------------------------------------------------------
-- 7a. FAQs
insert into public.knowledge_items
  (organisation_id, practice_id, category, title, body, keywords, status, draft, sort_order, version_no, published_at, created_at)
select p.organisation_id, f.practice_id, 'faqs', f.question, f.answer, f.keywords,
       case when not f.is_active then 'archived' else f.status end,
       case when f.draft is null then null else jsonb_strip_nulls(jsonb_build_object(
         'title', f.draft -> 'question', 'body', f.draft -> 'answer', 'keywords', f.draft -> 'keywords', 'sort_order', f.draft -> 'sort_order')) end,
       f.sort_order, case when f.status = 'published' then 1 else 0 end, f.published_at, f.created_at
  from public.faqs f join public.practices p on p.id = f.practice_id;

-- 7b. Custom entries (info, promotion, instruction)
insert into public.knowledge_items
  (organisation_id, practice_id, category, title, body, keywords, data, status, draft, expires_on, sort_order, version_no, published_at, created_at)
select p.organisation_id, e.practice_id,
       case e.kind when 'promotion' then 'promotions' else 'practice_information' end,
       e.title, e.body, e.keywords, jsonb_build_object('legacy_kind', e.kind),
       case when not e.is_active then 'archived' else e.status end,
       case when e.draft is null then null else jsonb_strip_nulls(jsonb_build_object(
         'title', e.draft -> 'title', 'body', e.draft -> 'body', 'keywords', e.draft -> 'keywords',
         'expires_on', e.draft -> 'expires_on', 'sort_order', e.draft -> 'sort_order')) end,
       e.expires_on, e.sort_order, case when e.status = 'published' then 1 else 0 end, e.published_at, e.created_at
  from public.knowledge_entries e join public.practices p on p.id = e.practice_id;

-- 7c. Policies and other single-value settings become slot items. Live values first...
insert into public.knowledge_items
  (organisation_id, practice_id, location_id, category, slot, title, body, status, version_no, published_at)
select p.organisation_id, s.practice_id,
       case when m.slot = 'parking_directions' then (select l.id from public.locations l where l.practice_id = s.practice_id and l.is_primary) end,
       m.category, m.slot, m.title, btrim(m.val), 'published', 1, coalesce(s.knowledge_published_at, now())
  from public.practice_settings s
  join public.practices p on p.id = s.practice_id
  cross join lateral (values
    ('policies', 'cancellation_policy', 'Cancellation policy', s.cancellation_policy),
    ('policies', 'deposit_policy', 'Deposit policy', s.deposit_policy),
    ('policies', 'late_arrival_policy', 'Late arrival policy', s.late_arrival_policy),
    ('policies', 'refund_policy', 'Refund policy', s.refund_policy),
    ('payment_options', 'payment_methods', 'Payment methods', s.payment_methods),
    ('preparation', 'appointment_preparation', 'Appointment preparation', s.appointment_preparation),
    ('practice_information', 'booking_instructions', 'How to book', s.booking_instructions),
    ('practice_information', 'greeting_message', 'Greeting', s.greeting_message),
    ('opening_hours_locations', 'parking_directions', 'Parking and directions', s.parking_directions)
  ) as m(category, slot, title, val)
 where m.val is not null and btrim(m.val) <> '';

-- ...then pending (unpublished) edits to those settings: an edit to a live item becomes its draft;
-- a value that never went live becomes a new draft item. Empty drafts are ignored.
update public.knowledge_items i
   set draft = jsonb_build_object('body', btrim(d.val))
  from (
    select s.practice_id, m.slot, m.val
      from public.practice_settings s
      cross join lateral (values
        ('cancellation_policy', s.draft -> 'policies' ->> 'cancellation_policy'),
        ('deposit_policy', s.draft -> 'policies' ->> 'deposit_policy'),
        ('late_arrival_policy', s.draft -> 'policies' ->> 'late_arrival_policy'),
        ('refund_policy', s.draft -> 'policies' ->> 'refund_policy'),
        ('payment_methods', s.draft -> 'policies' ->> 'payment_methods'),
        ('appointment_preparation', s.draft -> 'policies' ->> 'appointment_preparation'),
        ('booking_instructions', s.draft -> 'policies' ->> 'booking_instructions'),
        ('greeting_message', s.draft -> 'policies' ->> 'greeting_message'),
        ('parking_directions', s.draft -> 'business' ->> 'parking_directions')
      ) as m(slot, val)
     where s.draft is not null and m.val is not null and btrim(m.val) <> ''
  ) d
 where i.practice_id = d.practice_id and i.slot = d.slot and i.status = 'published';

insert into public.knowledge_items (organisation_id, practice_id, location_id, category, slot, title, body, status)
select p.organisation_id, d.practice_id,
       case when d.slot = 'parking_directions' then (select l.id from public.locations l where l.practice_id = d.practice_id and l.is_primary) end,
       d.category, d.slot, d.title, btrim(d.val), 'draft'
  from (
    select s.practice_id, m.category, m.slot, m.title, m.val
      from public.practice_settings s
      cross join lateral (values
        ('policies', 'cancellation_policy', 'Cancellation policy', s.draft -> 'policies' ->> 'cancellation_policy'),
        ('policies', 'deposit_policy', 'Deposit policy', s.draft -> 'policies' ->> 'deposit_policy'),
        ('policies', 'late_arrival_policy', 'Late arrival policy', s.draft -> 'policies' ->> 'late_arrival_policy'),
        ('policies', 'refund_policy', 'Refund policy', s.draft -> 'policies' ->> 'refund_policy'),
        ('payment_options', 'payment_methods', 'Payment methods', s.draft -> 'policies' ->> 'payment_methods'),
        ('preparation', 'appointment_preparation', 'Appointment preparation', s.draft -> 'policies' ->> 'appointment_preparation'),
        ('practice_information', 'booking_instructions', 'How to book', s.draft -> 'policies' ->> 'booking_instructions'),
        ('practice_information', 'greeting_message', 'Greeting', s.draft -> 'policies' ->> 'greeting_message'),
        ('opening_hours_locations', 'parking_directions', 'Parking and directions', s.draft -> 'business' ->> 'parking_directions')
      ) as m(category, slot, title, val)
     where s.draft is not null and m.val is not null and btrim(m.val) <> ''
  ) d
  join public.practices p on p.id = d.practice_id
 where not exists (select 1 from public.knowledge_items i where i.practice_id = d.practice_id and i.slot = d.slot and i.status <> 'archived');

-- 7d. Pending business-detail edits move onto their location (and the name stays on the practice).
update public.locations l
   set draft = nullif(jsonb_strip_nulls(jsonb_build_object(
         'address_line1', s.draft -> 'business' -> 'address_line1', 'address_line2', s.draft -> 'business' -> 'address_line2',
         'city', s.draft -> 'business' -> 'city', 'postcode', s.draft -> 'business' -> 'postcode',
         'phone', s.draft -> 'business' -> 'phone', 'email', s.draft -> 'business' -> 'email',
         'website', s.draft -> 'business' -> 'website', 'opening_hours', s.draft -> 'business' -> 'opening_hours')), '{}'::jsonb)
  from public.practice_settings s
 where l.practice_id = s.practice_id and l.is_primary and s.draft -> 'business' is not null;

update public.practice_settings
   set draft = case when draft -> 'business' ? 'name' then jsonb_build_object('name', draft -> 'business' -> 'name') else null end
 where draft is not null;

-- 7e. History starts at version 1 for everything already live.
insert into public.knowledge_versions (organisation_id, practice_id, entity_type, entity_id, version_no, snapshot, change_note)
select i.organisation_id, i.practice_id, 'item', i.id, 1,
       jsonb_build_object('title', i.title, 'body', i.body, 'keywords', i.keywords, 'data', i.data, 'effective_from', i.effective_from,
                          'expires_on', i.expires_on, 'ai_visible', i.ai_visible, 'sort_order', i.sort_order),
       'Migrated from the previous Knowledge Centre'
  from public.knowledge_items i where i.status = 'published';
insert into public.knowledge_versions (organisation_id, practice_id, entity_type, entity_id, version_no, snapshot, change_note)
select p.organisation_id, sv.practice_id, 'service', sv.id, 1,
       jsonb_build_object('name', sv.name, 'category', sv.category, 'description', sv.description, 'price_cents', sv.price_cents,
         'price_is_from', sv.price_is_from, 'duration_minutes', sv.duration_minutes, 'additional_info', sv.additional_info,
         'keywords', sv.keywords, 'is_active', sv.is_active, 'sort_order', sv.sort_order, 'effective_from', sv.effective_from,
         'expires_on', sv.expires_on, 'ai_visible', sv.ai_visible),
       'Migrated from the previous Knowledge Centre'
  from public.services sv join public.practices p on p.id = sv.practice_id where sv.status = 'published';

-- ---------------------------------------------------------------------------
-- 8. Remove what was migrated
-- ---------------------------------------------------------------------------
drop function public.search_faqs(uuid, text, integer);
drop function public.search_knowledge(uuid, text[], integer);
drop function public.publish_knowledge(uuid);
drop function public.discard_knowledge_drafts(uuid);
drop table public.faqs;
drop table public.knowledge_entries;
alter table public.practice_settings
  drop column cancellation_policy, drop column deposit_policy, drop column late_arrival_policy, drop column refund_policy,
  drop column payment_methods, drop column appointment_preparation, drop column booking_instructions,
  drop column greeting_message, drop column parking_directions;

-- ---------------------------------------------------------------------------
-- 9. Triggers
-- ---------------------------------------------------------------------------
-- Rows created by a signed-in user start as unpublished drafts; the organisation follows the practice.
create or replace function public.knowledge_items_before_insert()
returns trigger language plpgsql as $$
begin
  if new.practice_id is not null then
    select p.organisation_id into new.organisation_id from public.practices p where p.id = new.practice_id;
  end if;
  if auth.uid() is not null then
    new.status := 'draft'; new.published_at := null; new.draft := null; new.version_no := 0;
    new.clinically_reviewed_by := null; new.clinically_reviewed_on := null;
  end if;
  return new;
end $$;
create trigger knowledge_items_before_insert before insert on public.knowledge_items
  for each row execute function public.knowledge_items_before_insert();

-- Who created / last changed a row (signed-in users; the server leaves it alone).
create or replace function public.set_actor_columns()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then new.created_by := auth.uid(); end if;
    new.updated_by := auth.uid();
  end if;
  return new;
end $$;
create trigger knowledge_items_actor before insert or update on public.knowledge_items for each row execute function public.set_actor_columns();
create trigger services_actor before insert or update on public.services for each row execute function public.set_actor_columns();

-- Users may archive content immediately (taking wrong information away must never wait for a publish)
-- and may restore it only as a DRAFT. They can never set 'published' directly.
create or replace function public.knowledge_status_guard()
returns trigger language plpgsql as $$
begin
  if auth.uid() is not null and coalesce(current_setting('clinicmate.publishing', true), '') <> 'on'
     and new.status is distinct from old.status then
    if not (new.status = 'archived' or (old.status = 'archived' and new.status = 'draft')) then
      raise exception 'status can only change to archived, or from archived back to draft' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger knowledge_items_status_guard before update of status on public.knowledge_items for each row execute function public.knowledge_status_guard();
create trigger services_status_guard before update of status on public.services for each row execute function public.knowledge_status_guard();

-- A narrower item may override a broader one of the same category and organisation.
-- SECURITY DEFINER: the check must see the target item even when RLS would hide it from the caller
-- (an item in another practice or organisation), so the error is precise rather than "not found".
create or replace function public.knowledge_items_check_override()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_o public.knowledge_items%rowtype;
begin
  if new.overrides_item_id is not null then
    select * into v_o from public.knowledge_items where id = new.overrides_item_id;
    if not found or v_o.organisation_id <> new.organisation_id or v_o.category <> new.category then
      raise exception 'an item can only override an item of the same category in the same organisation' using errcode = '23514';
    end if;
    if (case when new.location_id is not null then 3 when new.practice_id is not null then 2 else 1 end)
       <= (case when v_o.location_id is not null then 3 when v_o.practice_id is not null then 2 else 1 end) then
      raise exception 'an item can only override an item with a broader scope' using errcode = '23514';
    end if;
    if v_o.practice_id is not null and v_o.practice_id is distinct from new.practice_id then
      raise exception 'an item can only override a shared item or an item of its own practice' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
create trigger knowledge_items_override_check before insert or update of overrides_item_id on public.knowledge_items
  for each row execute function public.knowledge_items_check_override();

-- Audit: what changed (never values), by whom.
create trigger knowledge_items_audit after insert or update or delete on public.knowledge_items
  for each row execute function public.audit_row_change('knowledge_item');
create trigger services_audit after insert or update or delete on public.services
  for each row execute function public.audit_row_change('service');
create trigger locations_audit after insert or update or delete on public.locations
  for each row execute function public.audit_row_change('location');

create or replace function public.knowledge_versions_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'knowledge_versions is append-only' using errcode = '42501';
end $$;
create trigger knowledge_versions_no_change before update on public.knowledge_versions
  for each row execute function public.knowledge_versions_immutable();

-- ---------------------------------------------------------------------------
-- 10. RLS and grants
-- ---------------------------------------------------------------------------
alter table public.knowledge_categories enable row level security;
alter table public.knowledge_items enable row level security;
alter table public.knowledge_versions enable row level security;
alter table public.knowledge_publications enable row level security;

create policy knowledge_categories_select on public.knowledge_categories for select to authenticated using (true);

-- Organisation-shared items (practice_id null) are read by anyone in the organisation and written by
-- organisation owners only. Practice and location items follow the practice permissions.
create policy knowledge_items_select on public.knowledge_items for select to authenticated using (
  case when practice_id is null then public.is_organisation_member(organisation_id)
       else public.has_practice_permission(practice_id, 'knowledge.view') end);
create policy knowledge_items_insert on public.knowledge_items for insert to authenticated with check (
  case when practice_id is null then public.has_organisation_permission(organisation_id, 'organisation.manage')
       else public.has_practice_permission(practice_id, 'knowledge.edit') end);
create policy knowledge_items_update on public.knowledge_items for update to authenticated
  using (case when practice_id is null then public.has_organisation_permission(organisation_id, 'organisation.manage')
              else public.has_practice_permission(practice_id, 'knowledge.edit') end)
  with check (case when practice_id is null then public.has_organisation_permission(organisation_id, 'organisation.manage')
                   else public.has_practice_permission(practice_id, 'knowledge.edit') end);
-- Only never-published drafts can be deleted; everything else is archived.
create policy knowledge_items_delete on public.knowledge_items for delete to authenticated using (
  status = 'draft' and published_at is null and
  case when practice_id is null then public.has_organisation_permission(organisation_id, 'organisation.manage')
       else public.has_practice_permission(practice_id, 'knowledge.edit') end);

create policy knowledge_versions_select on public.knowledge_versions for select to authenticated using (
  case when practice_id is null then public.is_organisation_member(organisation_id)
       else public.has_practice_permission(practice_id, 'knowledge.view') end);
create policy knowledge_publications_select on public.knowledge_publications for select to authenticated using (
  case when practice_id is null then public.is_organisation_member(organisation_id)
       else public.has_practice_permission(practice_id, 'knowledge.view') end);

revoke all on public.knowledge_categories, public.knowledge_items, public.knowledge_versions, public.knowledge_publications from anon, authenticated;
grant select on public.knowledge_categories, public.knowledge_items, public.knowledge_versions, public.knowledge_publications to authenticated;
-- Live columns are never user-writable: content edits go to `draft`; ai_visible is an immediate safety switch.
grant insert (organisation_id, practice_id, location_id, category, slot, overrides_item_id, title, body, keywords, data, effective_from, expires_on, ai_visible, sort_order)
  on public.knowledge_items to authenticated;
grant update (draft, ai_visible, status) on public.knowledge_items to authenticated;
grant delete on public.knowledge_items to authenticated;

-- services: add the new columns to the insert grant; ai_visible and status (archive) are immediate.
grant insert (location_id, overrides_service_id, effective_from, expires_on, ai_visible) on public.services to authenticated;
grant update (ai_visible, status) on public.services to authenticated;
-- Only never-published drafts can be deleted; everything else is archived.
drop policy services_delete on public.services;
create policy services_delete on public.services for delete to authenticated using (
  status = 'draft' and published_at is null and public.has_practice_permission(practice_id, 'knowledge.edit'));

-- locations: content is changed through `draft` + publish for EVERY location. The structural fields
-- (name, active flag) and creation stay with locations.manage.
drop policy locations_insert on public.locations;
drop policy locations_update on public.locations;
drop policy locations_delete on public.locations;
create policy locations_insert on public.locations for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'locations.manage') and not is_primary);
create policy locations_update on public.locations for update to authenticated
  using (public.has_practice_permission(practice_id, 'locations.manage'))
  with check (public.has_practice_permission(practice_id, 'locations.manage'));
create policy locations_delete on public.locations for delete to authenticated
  using (public.has_practice_permission(practice_id, 'locations.manage') and not is_primary);
revoke insert, update on public.locations from authenticated;
grant insert (practice_id, name, draft) on public.locations to authenticated;
grant update (name, is_active, draft) on public.locations to authenticated;

-- practice_settings.draft now only holds a pending practice name.
revoke update on public.practice_settings from authenticated;
grant update (ai_enabled, notification_emails, notify_on_handoff, notify_on_appointment_request, data_retention_days, draft)
  on public.practice_settings to authenticated;

revoke execute on function public.knowledge_items_before_insert() from public, anon, authenticated;
revoke execute on function public.set_actor_columns() from public, anon, authenticated;
revoke execute on function public.knowledge_status_guard() from public, anon, authenticated;
revoke execute on function public.knowledge_items_check_override() from public, anon, authenticated;
revoke execute on function public.knowledge_versions_immutable() from public, anon, authenticated;
