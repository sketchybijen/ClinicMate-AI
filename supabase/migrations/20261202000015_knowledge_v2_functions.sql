-- Phase 3: Knowledge Centre v2 functions.
--
--   ai_knowledge_items / ai_services   what the assistant may use for a practice (and location) today:
--                                      published, AI-visible, inside its date window, quote-only
--                                      categories only once clinically reviewed, narrower scopes
--                                      overriding broader ones. The ONLY door the assistant uses.
--   search_knowledge                   ranked retrieval over exactly that set.
--   publish_knowledge / discard_knowledge_drafts           for one practice (its items, services,
--                                      locations, name). Every change gets a version snapshot.
--   publish_shared_knowledge / discard_shared_knowledge_drafts   organisation-wide items (owners).
--   review_knowledge_item              a clinician confirms published clinical wording.
--   restore_knowledge_version          copies an old version back into the DRAFT (never live).

-- ---------------------------------------------------------------------------
-- 1. What the assistant may use
-- ---------------------------------------------------------------------------
create or replace function public.ai_knowledge_items(p_practice_id uuid, p_location_id uuid default null, p_as_of date default current_date)
returns setof public.knowledge_items
language sql stable security invoker set search_path = public as $$
  with org as (select organisation_id from public.practices where id = p_practice_id),
  cand as (
    select i.* from public.knowledge_items i
      join org on org.organisation_id = i.organisation_id
      join public.knowledge_categories c on c.key = i.category
     where i.status = 'published' and i.ai_visible
       and (c.ai_handling = 'answer' or i.clinically_reviewed_on is not null)
       and (i.effective_from is null or i.effective_from <= p_as_of)
       and (i.expires_on is null or i.expires_on >= p_as_of)
       and (i.practice_id is null
            or (i.practice_id = p_practice_id and (i.location_id is null or i.location_id = p_location_id)))
  )
  select c.* from cand c
   where not exists (
     select 1 from cand o
      where o.id <> c.id and (
        o.overrides_item_id = c.id
        or (o.slot is not null and o.slot = c.slot and o.category = c.category
            and (case when o.location_id is not null then 3 when o.practice_id is not null then 2 else 1 end)
              > (case when c.location_id is not null then 3 when c.practice_id is not null then 2 else 1 end))));
$$;

create or replace function public.ai_services(p_practice_id uuid, p_location_id uuid default null, p_as_of date default current_date)
returns setof public.services
language sql stable security invoker set search_path = public as $$
  with cand as (
    select s.* from public.services s
     where s.practice_id = p_practice_id and s.status = 'published' and s.is_active and s.ai_visible
       and (s.effective_from is null or s.effective_from <= p_as_of)
       and (s.expires_on is null or s.expires_on >= p_as_of)
       and (s.location_id is null or s.location_id = p_location_id)
  )
  select c.* from cand c
   where not exists (select 1 from cand o where o.id <> c.id and o.overrides_service_id = c.id);
$$;

create or replace function public.search_knowledge(p_practice_id uuid, p_location_id uuid, p_terms text[], p_limit integer default 6)
returns table (kind text, id uuid, rank real)
language sql stable security invoker set search_path = public as $$
  with terms as (
    select string_agg(quote_literal(t), ' | ') as expr
    from (select distinct lower(t) as t from unnest(p_terms) as t where t ~* '^[a-z0-9]{2,30}$') x
  ), q as (
    select to_tsquery('english', expr) as tsq from terms where expr is not null
  ), hits as (
    select 'item'::text as kind, i.id, ts_rank_cd(i.search, q.tsq) as rank
      from public.ai_knowledge_items(p_practice_id, p_location_id) i, q where i.search @@ q.tsq
    union all
    select 'service', s.id, ts_rank_cd(s.search, q.tsq)
      from public.ai_services(p_practice_id, p_location_id) s, q where s.search @@ q.tsq
  )
  select kind, id, rank from hits order by rank desc limit greatest(p_limit, 1) * 3;
$$;

-- ---------------------------------------------------------------------------
-- 2. Publishing. One transaction: any constraint violation aborts the whole publish.
--    The status guard is lifted only inside these functions (clinicmate.publishing).
-- ---------------------------------------------------------------------------
create or replace function public.publish_knowledge(p_practice_id uuid, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org uuid; v_items integer; v_services integer; v_locations integer; v_name boolean := false; v_version integer; d jsonb;
begin
  if not public.has_practice_permission(p_practice_id, 'knowledge.publish') then
    raise exception 'you do not have permission to publish knowledge' using errcode = '42501';
  end if;
  select organisation_id into v_org from public.practices where id = p_practice_id;
  perform set_config('clinicmate.publishing', 'on', true);

  with changed as (
    update public.knowledge_items i set
      title = case when i.draft ? 'title' then i.draft ->> 'title' else i.title end,
      body = case when i.draft ? 'body' then i.draft ->> 'body' else i.body end,
      keywords = case when i.draft ? 'keywords' then nullif(i.draft ->> 'keywords', '') else i.keywords end,
      data = case when i.draft ? 'data' then i.draft -> 'data' else i.data end,
      effective_from = case when i.draft ? 'effective_from' then nullif(i.draft ->> 'effective_from', '')::date else i.effective_from end,
      expires_on = case when i.draft ? 'expires_on' then nullif(i.draft ->> 'expires_on', '')::date else i.expires_on end,
      ai_visible = case when i.draft ? 'ai_visible' then (i.draft ->> 'ai_visible')::boolean else i.ai_visible end,
      sort_order = case when i.draft ? 'sort_order' then (i.draft ->> 'sort_order')::integer else i.sort_order end,
      -- Changed clinical wording needs a fresh clinician review.
      clinically_reviewed_by = case when i.draft ?| array['title', 'body', 'data'] then null else i.clinically_reviewed_by end,
      clinically_reviewed_on = case when i.draft ?| array['title', 'body', 'data'] then null else i.clinically_reviewed_on end,
      status = 'published', draft = null, version_no = i.version_no + 1, published_at = now(), published_by = auth.uid()
    where i.practice_id = p_practice_id and i.status <> 'archived' and (i.status = 'draft' or i.draft is not null)
    returning i.*
  )
  insert into public.knowledge_versions (organisation_id, practice_id, entity_type, entity_id, version_no, snapshot, change_note, created_by)
  select c.organisation_id, c.practice_id, 'item', c.id, c.version_no,
         jsonb_build_object('title', c.title, 'body', c.body, 'keywords', c.keywords, 'data', c.data, 'effective_from', c.effective_from,
                            'expires_on', c.expires_on, 'ai_visible', c.ai_visible, 'sort_order', c.sort_order),
         p_note, auth.uid()
    from changed c;
  get diagnostics v_items = row_count;

  with changed as (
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
      effective_from = case when s.draft ? 'effective_from' then nullif(s.draft ->> 'effective_from', '')::date else s.effective_from end,
      expires_on = case when s.draft ? 'expires_on' then nullif(s.draft ->> 'expires_on', '')::date else s.expires_on end,
      ai_visible = case when s.draft ? 'ai_visible' then (s.draft ->> 'ai_visible')::boolean else s.ai_visible end,
      status = 'published', draft = null, version_no = s.version_no + 1, published_at = now()
    where s.practice_id = p_practice_id and s.status <> 'archived' and (s.status = 'draft' or s.draft is not null)
    returning s.*
  )
  insert into public.knowledge_versions (organisation_id, practice_id, entity_type, entity_id, version_no, snapshot, change_note, created_by)
  select v_org, c.practice_id, 'service', c.id, c.version_no,
         jsonb_build_object('name', c.name, 'category', c.category, 'description', c.description, 'price_cents', c.price_cents,
           'price_is_from', c.price_is_from, 'duration_minutes', c.duration_minutes, 'additional_info', c.additional_info,
           'keywords', c.keywords, 'is_active', c.is_active, 'sort_order', c.sort_order, 'effective_from', c.effective_from,
           'expires_on', c.expires_on, 'ai_visible', c.ai_visible),
         p_note, auth.uid()
    from changed c;
  get diagnostics v_services = row_count;

  with changed as (
    update public.locations l set
      address_line1 = case when l.draft ? 'address_line1' then nullif(l.draft ->> 'address_line1', '') else l.address_line1 end,
      address_line2 = case when l.draft ? 'address_line2' then nullif(l.draft ->> 'address_line2', '') else l.address_line2 end,
      city = case when l.draft ? 'city' then nullif(l.draft ->> 'city', '') else l.city end,
      postcode = case when l.draft ? 'postcode' then nullif(l.draft ->> 'postcode', '') else l.postcode end,
      phone = case when l.draft ? 'phone' then nullif(l.draft ->> 'phone', '') else l.phone end,
      email = case when l.draft ? 'email' then nullif(l.draft ->> 'email', '') else l.email end,
      website = case when l.draft ? 'website' then nullif(l.draft ->> 'website', '') else l.website end,
      opening_hours = case when l.draft ? 'opening_hours' then l.draft -> 'opening_hours' else l.opening_hours end,
      draft = null, version_no = l.version_no + 1, published_at = now()
    where l.practice_id = p_practice_id and l.draft is not null
    returning l.*
  )
  insert into public.knowledge_versions (organisation_id, practice_id, entity_type, entity_id, version_no, snapshot, change_note, created_by)
  select v_org, c.practice_id, 'location', c.id, c.version_no,
         jsonb_build_object('name', c.name, 'address_line1', c.address_line1, 'address_line2', c.address_line2, 'city', c.city,
           'postcode', c.postcode, 'phone', c.phone, 'email', c.email, 'website', c.website, 'opening_hours', c.opening_hours),
         p_note, auth.uid()
    from changed c;
  get diagnostics v_locations = row_count;

  select draft into d from public.practice_settings where practice_id = p_practice_id for update;
  if d is not null and d ? 'name' then
    update public.practices set name = d ->> 'name' where id = p_practice_id;
    v_name := true;
  end if;

  update public.practice_settings
     set draft = null, knowledge_version = knowledge_version + 1,
         knowledge_published_at = now(), knowledge_published_by = auth.uid()
   where practice_id = p_practice_id
   returning knowledge_version into v_version;

  insert into public.knowledge_publications (organisation_id, practice_id, version_no, note, counts, published_by)
  values (v_org, p_practice_id, v_version, p_note,
          jsonb_build_object('items', v_items, 'services', v_services, 'locations', v_locations, 'name', v_name), auth.uid());
  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (p_practice_id, auth.uid(), public.audit_actor_type(), 'knowledge.publish', 'practice', p_practice_id,
          jsonb_build_object('version', v_version, 'items', v_items, 'services', v_services, 'locations', v_locations));

  return jsonb_build_object('items', v_items, 'services', v_services, 'locations', v_locations, 'name', v_name, 'version', v_version);
end $$;

create or replace function public.discard_knowledge_drafts(p_practice_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_items integer; v_services integer;
begin
  if not public.has_practice_permission(p_practice_id, 'knowledge.edit') then
    raise exception 'you do not have permission to discard changes' using errcode = '42501';
  end if;
  perform set_config('clinicmate.publishing', 'on', true);
  delete from public.knowledge_items where practice_id = p_practice_id and status = 'draft' and published_at is null;
  get diagnostics v_items = row_count;
  delete from public.services where practice_id = p_practice_id and status = 'draft' and published_at is null;
  get diagnostics v_services = row_count;
  -- Restored-but-unpublished items go back to the archive.
  update public.knowledge_items set status = 'archived', draft = null where practice_id = p_practice_id and status = 'draft' and published_at is not null;
  update public.services set status = 'archived', draft = null where practice_id = p_practice_id and status = 'draft' and published_at is not null;
  update public.knowledge_items set draft = null where practice_id = p_practice_id and draft is not null;
  update public.services set draft = null where practice_id = p_practice_id and draft is not null;
  update public.locations set draft = null where practice_id = p_practice_id and draft is not null;
  update public.practice_settings set draft = null where practice_id = p_practice_id;
  return jsonb_build_object('removed_items', v_items, 'removed_services', v_services);
end $$;

-- Organisation-wide items: published by organisation owners.
create or replace function public.publish_shared_knowledge(p_organisation_id uuid, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_items integer;
begin
  if not public.has_organisation_permission(p_organisation_id, 'organisation.manage') then
    raise exception 'only an organisation owner can publish shared knowledge' using errcode = '42501';
  end if;
  perform set_config('clinicmate.publishing', 'on', true);
  with changed as (
    update public.knowledge_items i set
      title = case when i.draft ? 'title' then i.draft ->> 'title' else i.title end,
      body = case when i.draft ? 'body' then i.draft ->> 'body' else i.body end,
      keywords = case when i.draft ? 'keywords' then nullif(i.draft ->> 'keywords', '') else i.keywords end,
      data = case when i.draft ? 'data' then i.draft -> 'data' else i.data end,
      effective_from = case when i.draft ? 'effective_from' then nullif(i.draft ->> 'effective_from', '')::date else i.effective_from end,
      expires_on = case when i.draft ? 'expires_on' then nullif(i.draft ->> 'expires_on', '')::date else i.expires_on end,
      ai_visible = case when i.draft ? 'ai_visible' then (i.draft ->> 'ai_visible')::boolean else i.ai_visible end,
      sort_order = case when i.draft ? 'sort_order' then (i.draft ->> 'sort_order')::integer else i.sort_order end,
      clinically_reviewed_by = case when i.draft ?| array['title', 'body', 'data'] then null else i.clinically_reviewed_by end,
      clinically_reviewed_on = case when i.draft ?| array['title', 'body', 'data'] then null else i.clinically_reviewed_on end,
      status = 'published', draft = null, version_no = i.version_no + 1, published_at = now(), published_by = auth.uid()
    where i.organisation_id = p_organisation_id and i.practice_id is null and i.status <> 'archived' and (i.status = 'draft' or i.draft is not null)
    returning i.*
  )
  insert into public.knowledge_versions (organisation_id, practice_id, entity_type, entity_id, version_no, snapshot, change_note, created_by)
  select c.organisation_id, null, 'item', c.id, c.version_no,
         jsonb_build_object('title', c.title, 'body', c.body, 'keywords', c.keywords, 'data', c.data, 'effective_from', c.effective_from,
                            'expires_on', c.expires_on, 'ai_visible', c.ai_visible, 'sort_order', c.sort_order),
         p_note, auth.uid()
    from changed c;
  get diagnostics v_items = row_count;
  insert into public.knowledge_publications (organisation_id, practice_id, version_no, note, counts, published_by)
  values (p_organisation_id, null, coalesce((select max(version_no) from public.knowledge_publications where organisation_id = p_organisation_id and practice_id is null), 0) + 1,
          p_note, jsonb_build_object('items', v_items), auth.uid());
  return jsonb_build_object('items', v_items);
end $$;

create or replace function public.discard_shared_knowledge_drafts(p_organisation_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_items integer;
begin
  if not public.has_organisation_permission(p_organisation_id, 'organisation.manage') then
    raise exception 'only an organisation owner can discard shared changes' using errcode = '42501';
  end if;
  perform set_config('clinicmate.publishing', 'on', true);
  delete from public.knowledge_items where organisation_id = p_organisation_id and practice_id is null and status = 'draft' and published_at is null;
  get diagnostics v_items = row_count;
  update public.knowledge_items set status = 'archived', draft = null where organisation_id = p_organisation_id and practice_id is null and status = 'draft' and published_at is not null;
  update public.knowledge_items set draft = null where organisation_id = p_organisation_id and practice_id is null and draft is not null;
  return jsonb_build_object('removed_items', v_items);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Clinical review of published quote-only wording
-- ---------------------------------------------------------------------------
create or replace function public.review_knowledge_item(p_item_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_i public.knowledge_items%rowtype; v_handling text; v_ok boolean;
begin
  select * into v_i from public.knowledge_items where id = p_item_id;
  if not found then
    raise exception 'item not found or no permission' using errcode = '42501';
  end if;
  if v_i.practice_id is not null then
    v_ok := public.has_practice_permission(v_i.practice_id, 'knowledge.clinical_review');
  else
    -- shared wording: a clinician of any practice in the organisation, or an organisation owner
    v_ok := public.has_organisation_permission(v_i.organisation_id, 'knowledge.clinical_review')
      or exists (select 1 from public.practice_members m
                 join public.practices p on p.id = m.practice_id
                 join public.role_permissions rp on rp.role = m.role
                where p.organisation_id = v_i.organisation_id and m.user_id = auth.uid() and m.status = 'active'
                  and rp.permission = 'knowledge.clinical_review');
  end if;
  if not v_ok then
    raise exception 'item not found or no permission' using errcode = '42501';
  end if;
  select ai_handling into v_handling from public.knowledge_categories where key = v_i.category;
  if v_handling <> 'quote_only' then
    raise exception 'this category does not need clinical review' using errcode = '22023';
  end if;
  if v_i.status <> 'published' then
    raise exception 'only published wording can be reviewed' using errcode = '22023';
  end if;
  update public.knowledge_items set clinically_reviewed_by = auth.uid(), clinically_reviewed_on = current_date where id = p_item_id;
  return jsonb_build_object('reviewed_on', current_date);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Restore: copy an old version into the DRAFT. Nothing changes for patients until it is published.
-- ---------------------------------------------------------------------------
create or replace function public.restore_knowledge_version(p_entity_type text, p_entity_id uuid, p_version_no integer)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_snap jsonb; v_org uuid; v_practice uuid; v_allowed boolean;
begin
  select snapshot, organisation_id, practice_id into v_snap, v_org, v_practice
    from public.knowledge_versions where entity_type = p_entity_type and entity_id = p_entity_id and version_no = p_version_no;
  if v_snap is null then
    raise exception 'version not found' using errcode = 'P0002';
  end if;
  v_allowed := case when v_practice is null then public.has_organisation_permission(v_org, 'organisation.manage')
                    else public.has_practice_permission(v_practice, case p_entity_type when 'location' then 'locations.manage' else 'knowledge.edit' end) end;
  if not v_allowed then
    raise exception 'you do not have permission to restore this version' using errcode = '42501';
  end if;
  if p_entity_type = 'item' then
    update public.knowledge_items set draft = v_snap - 'name' where id = p_entity_id and status <> 'archived';
  elsif p_entity_type = 'service' then
    update public.services set draft = v_snap where id = p_entity_id and status <> 'archived';
  else
    update public.locations set draft = v_snap - 'name' where id = p_entity_id;
  end if;
  if not found then
    raise exception 'nothing to restore into (archived or missing)' using errcode = 'P0002';
  end if;
  return jsonb_build_object('restored_version', p_version_no, 'as_draft', true);
end $$;

-- ---------------------------------------------------------------------------
-- 5. Privileges
-- ---------------------------------------------------------------------------
revoke execute on function public.ai_knowledge_items(uuid, uuid, date) from public, anon;
revoke execute on function public.ai_services(uuid, uuid, date) from public, anon;
revoke execute on function public.search_knowledge(uuid, uuid, text[], integer) from public, anon;
revoke execute on function public.publish_knowledge(uuid, text) from public, anon;
revoke execute on function public.discard_knowledge_drafts(uuid) from public, anon;
revoke execute on function public.publish_shared_knowledge(uuid, text) from public, anon;
revoke execute on function public.discard_shared_knowledge_drafts(uuid) from public, anon;
revoke execute on function public.review_knowledge_item(uuid) from public, anon;
revoke execute on function public.restore_knowledge_version(text, uuid, integer) from public, anon;
grant execute on function public.ai_knowledge_items(uuid, uuid, date) to authenticated;
grant execute on function public.ai_services(uuid, uuid, date) to authenticated;
grant execute on function public.search_knowledge(uuid, uuid, text[], integer) to authenticated;
grant execute on function public.publish_knowledge(uuid, text) to authenticated;
grant execute on function public.discard_knowledge_drafts(uuid) to authenticated;
grant execute on function public.publish_shared_knowledge(uuid, text) to authenticated;
grant execute on function public.discard_shared_knowledge_drafts(uuid) to authenticated;
grant execute on function public.review_knowledge_item(uuid) to authenticated;
grant execute on function public.restore_knowledge_version(text, uuid, integer) to authenticated;
