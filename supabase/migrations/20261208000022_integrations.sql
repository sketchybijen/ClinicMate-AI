-- Phase 7c: integration adapters (practice management systems).
--
-- ClinicMate does not replace a practice management system: it reads from one. An adapter fetches
-- patients (and later appointments) from an external system; every record then goes through the SAME
-- duplicate-safe intake engine a CSV import uses, so a sync can link, create or send to the review
-- queue, but never overwrite what staff have entered.
--
-- NO REAL VENDOR IS IMPLEMENTED. The only adapter that exists is a mock one that produces synthetic
-- records; the contract is defined so a real adapter can be written without changing anything else.
--
-- Credentials are encrypted before they reach this table (AES-256-GCM, the same helper as the
-- WhatsApp token) and are never readable by a signed-in user: the column is not granted to anyone.

alter table public.import_runs drop constraint import_runs_kind_check;
alter table public.import_runs add constraint import_runs_kind_check check (kind in ('patients', 'pms_patients'));

-- A run now says what it came from, so the job knows whether the records were typed into a file by
-- staff or pulled from another system. The old signature is dropped so no call is ambiguous.
drop function public.start_import_run(uuid, text, jsonb, jsonb, uuid);
create or replace function public.start_import_run(
  p_practice_id uuid, p_file_name text, p_mapping jsonb, p_rows jsonb, p_started_by uuid, p_kind text default 'patients'
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_run uuid; v_count integer;
begin
  if p_kind not in ('patients', 'pms_patients') then
    raise exception 'unknown import kind' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_rows);
  if v_count = 0 then raise exception 'there is nothing to import' using errcode = '22023'; end if;
  if v_count > 20000 then raise exception 'that file has too many rows (20000 maximum)' using errcode = '22023'; end if;

  insert into public.import_runs (practice_id, kind, file_name, mapping, total_rows, status, started_by)
  values (p_practice_id, p_kind, p_file_name, coalesce(p_mapping, '{}'::jsonb), v_count, 'pending', p_started_by)
  returning id into v_run;

  insert into public.import_rows (practice_id, run_id, row_number, payload)
  select p_practice_id, v_run, (r.ord)::integer, r.value
    from jsonb_array_elements(p_rows) with ordinality as r(value, ord);

  insert into public.jobs (practice_id, type, payload, dedupe_key)
  values (p_practice_id, 'import_patients', jsonb_build_object('run_id', v_run), 'import:' || v_run);
  return v_run;
end $$;
revoke execute on function public.start_import_run(uuid, text, jsonb, jsonb, uuid, text) from public, anon, authenticated;

create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  provider text not null check (provider in ('mock_pms')),
  status text not null default 'disconnected' check (status in ('disconnected', 'connected', 'error')),
  -- Settings a person may see (a base URL, a site reference). Never secrets.
  settings jsonb not null default '{}'::jsonb check (pg_column_size(settings) <= 4096),
  -- AES-256-GCM, written and read only by the server.
  credentials_encrypted text,
  sync_patients boolean not null default true,
  last_sync_at timestamptz,
  last_sync_run_id uuid,
  last_error text check (last_error is null or char_length(last_error) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (practice_id, provider)
);
create index integrations_practice_idx on public.integrations (practice_id);
create trigger integrations_updated_at before update on public.integrations
  for each row execute function public.set_updated_at();
create trigger integrations_audit after insert or update or delete on public.integrations
  for each row execute function public.audit_row_change('integration');

alter table public.integrations enable row level security;

-- Members see that an integration exists and how it is doing; only integrations.manage changes it,
-- and nobody gets the credentials column (it is left out of every grant below).
create policy integrations_select on public.integrations for select to authenticated
  using (public.is_practice_member(practice_id));
create policy integrations_insert on public.integrations for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'integrations.manage'));
create policy integrations_update on public.integrations for update to authenticated
  using (public.has_practice_permission(practice_id, 'integrations.manage'))
  with check (public.has_practice_permission(practice_id, 'integrations.manage'));
create policy integrations_delete on public.integrations for delete to authenticated
  using (public.has_practice_permission(practice_id, 'integrations.manage'));

-- Supabase grants new tables to the API roles by default, so every table is taken away first
-- and only the intended columns are given back.
revoke all on public.integrations from anon, authenticated;
grant select (id, practice_id, provider, status, settings, sync_patients, last_sync_at, last_sync_run_id, last_error, created_at, updated_at)
  on public.integrations to authenticated;
grant insert (practice_id, provider, settings, sync_patients) on public.integrations to authenticated;
grant update (settings, sync_patients) on public.integrations to authenticated;
grant delete on public.integrations to authenticated;

-- Status, credentials and sync bookkeeping are server-owned: a user cannot mark an integration
-- connected, and changing the settings disconnects it until it is tested again.
create or replace function public.integrations_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'disconnected';
    new.credentials_encrypted := null;
    new.last_sync_at := null; new.last_sync_run_id := null; new.last_error := null;
  elsif auth.uid() is not null then
    if new.settings is distinct from old.settings then
      new.status := 'disconnected';
      new.credentials_encrypted := null;
      new.last_error := null;
    else
      new.status := old.status;
      new.credentials_encrypted := old.credentials_encrypted;
      new.last_error := old.last_error;
    end if;
    new.last_sync_at := old.last_sync_at;
    new.last_sync_run_id := old.last_sync_run_id;
    new.practice_id := old.practice_id;
    new.provider := old.provider;
  end if;
  return new;
end $$;
create trigger integrations_before_write before insert or update on public.integrations
  for each row execute function public.integrations_before_write();

-- ---------------------------------------------------------------------------
-- Server-side bookkeeping (service role only)
-- ---------------------------------------------------------------------------
create or replace function public.set_integration_credentials(p_practice_id uuid, p_provider text, p_encrypted text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.integrations
     set credentials_encrypted = p_encrypted, status = case when p_encrypted is null then 'disconnected' else 'connected' end,
         last_error = null
   where practice_id = p_practice_id and provider = p_provider;
  if not found then raise exception 'integration not found' using errcode = 'P0002'; end if;
end $$;

create or replace function public.record_integration_sync(p_integration_id uuid, p_run_id uuid, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.integrations
     set last_sync_at = now(),
         last_sync_run_id = coalesce(p_run_id, last_sync_run_id),
         status = case when p_error is null then 'connected' else 'error' end,
         last_error = left(nullif(btrim(p_error), ''), 300)
   where id = p_integration_id;
end $$;

revoke execute on function public.integrations_before_write() from public, anon, authenticated;
revoke execute on function public.set_integration_credentials(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.record_integration_sync(uuid, uuid, text) from public, anon, authenticated;
