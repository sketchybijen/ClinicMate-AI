-- Application functions (RPC).

-- ---------------------------------------------------------------------------
-- Onboarding: create a salon, make the caller its owner, create default settings.
-- Runs as definer because ordinary users have no INSERT rights on salons.
-- The caller's identity comes from auth.uid(), never from a parameter.
-- ---------------------------------------------------------------------------
create or replace function public.create_salon_with_owner(
  p_name text,
  p_category text,
  p_address text default null,
  p_phone text default null,
  p_opening_hours jsonb default '{}'::jsonb,
  p_owner_name text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_salon uuid;
begin
  if v_user is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if exists (select 1 from public.salon_members where user_id = v_user) then
    raise exception 'user already belongs to a salon' using errcode = '23505';
  end if;

  insert into public.salons (name, category, address, phone, opening_hours)
  values (p_name, p_category, p_address, p_phone, coalesce(p_opening_hours, '{}'::jsonb))
  returning id into v_salon;

  insert into public.salon_members (salon_id, user_id, role) values (v_salon, v_user, 'owner');
  insert into public.salon_settings (salon_id) values (v_salon);

  if p_owner_name is not null then
    update public.users set full_name = p_owner_name where id = v_user;
  end if;
  return v_salon;
end $$;

revoke execute on function public.create_salon_with_owner(text, text, text, text, jsonb, text)
  from public, anon;
grant execute on function public.create_salon_with_owner(text, text, text, text, jsonb, text)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Job queue: claim runnable jobs atomically. FOR UPDATE SKIP LOCKED lets several
-- workers (webhook `after()` + cron) run concurrently without double-processing.
-- Jobs stuck in 'processing' for > 5 minutes are considered abandoned and re-claimed.
-- ---------------------------------------------------------------------------
create or replace function public.claim_jobs(p_limit integer default 5, p_job_id uuid default null)
returns setof public.jobs
language plpgsql security invoker set search_path = public as $$
begin
  return query
  with picked as (
    select id from public.jobs
    where (
        (status in ('pending', 'failed') and run_at <= now())
        or (status = 'processing' and locked_at < now() - interval '5 minutes')
      )
      and attempts < max_attempts
      and (p_job_id is null or id = p_job_id)
    order by run_at
    limit p_limit
    for update skip locked
  )
  update public.jobs j
     set status = 'processing', locked_at = now(), attempts = j.attempts + 1
    from picked
   where j.id = picked.id
  returning j.*;
end $$;

revoke execute on function public.claim_jobs(integer, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Knowledge retrieval: rank a salon's active FAQs against a customer message using
-- Postgres full-text search. SECURITY INVOKER so RLS still applies for user sessions;
-- the AI pipeline calls it with the service role and passes the salon explicitly.
-- ---------------------------------------------------------------------------
create or replace function public.search_faqs(p_salon_id uuid, p_query text, p_limit integer default 5)
returns table (id uuid, question text, answer text, rank real)
language sql stable security invoker set search_path = public as $$
  select f.id, f.question, f.answer, ts_rank(f.search, q) as rank
  from public.faqs f, websearch_to_tsquery('english', p_query) q
  where f.salon_id = p_salon_id and f.is_active and f.search @@ q
  order by rank desc
  limit p_limit;
$$;
revoke execute on function public.search_faqs(uuid, text, integer) from public, anon;
grant execute on function public.search_faqs(uuid, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Dashboard summary: one round trip, evaluated under the caller's RLS.
-- ---------------------------------------------------------------------------
create or replace function public.dashboard_summary(p_salon_id uuid)
returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'total_enquiries', (select count(*) from public.conversations where salon_id = p_salon_id),
    'new_enquiries', (select count(*) from public.conversations
                       where salon_id = p_salon_id and created_at > now() - interval '7 days'),
    'unread_conversations', (select count(*) from public.conversations
                              where salon_id = p_salon_id and unread_count > 0),
    'pending_requests', (select count(*) from public.appointment_requests
                          where salon_id = p_salon_id and status = 'PENDING'),
    'open_handoffs', (select count(*) from public.handoffs
                       where salon_id = p_salon_id and status = 'open')
  );
$$;
revoke execute on function public.dashboard_summary(uuid) from public, anon;
grant execute on function public.dashboard_summary(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Retention: delete conversations (and cascading messages) with no activity
-- for longer than each salon's data_retention_days, plus old webhook payloads.
-- Called by the daily cron route with the service role.
-- ---------------------------------------------------------------------------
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
    using public.salon_settings s
    where s.salon_id = c.salon_id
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
revoke execute on function public.purge_expired_data() from public, anon, authenticated;
