-- Phase 7b: CSV imports and exports.
--
-- An import is deliberately a two-stage, resumable job rather than one long request:
--   1. the rows are parsed and staged in `import_rows` (personal data, kept only while the run lasts)
--   2. a background job works through them in batches with the existing duplicate-safe intake engine
--      (create / link / send to the review queue), updating the counters on `import_runs`
--   3. when the run finishes the staged rows are deleted: what remains is counts and per-row errors
--      by row NUMBER, never the values that failed.
--
-- Nothing an import brings in is ever treated as consent: `source = 'csv_import'` cannot grant consent
-- (see the consent ledger), and imported people are not messaged by any automation.

-- A dedicated permission: importing writes many patient records at once, so it is kept to the
-- people who are accountable for the list (owners and practice managers), not everyone who may
-- edit a single patient.
insert into public.permissions (key, description) values
  ('patients.import', 'Import patients from a file');
insert into public.role_permissions (role, permission) values
  ('organisation_owner', 'patients.import'),
  ('practice_manager', 'patients.import');

create table public.import_runs (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  kind text not null default 'patients' check (kind in ('patients')),
  file_name text not null check (char_length(btrim(file_name)) between 1 and 255),
  status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'failed', 'cancelled')),
  -- { "first_name": 0, "email": 3, ... } column positions chosen (or detected) at upload time
  mapping jsonb not null default '{}'::jsonb check (pg_column_size(mapping) <= 4096),
  total_rows integer not null default 0 check (total_rows >= 0),
  processed_rows integer not null default 0 check (processed_rows >= 0),
  created_count integer not null default 0,
  linked_count integer not null default 0,
  review_count integer not null default 0,
  failed_count integer not null default 0,
  -- [{ "row": 12, "error": "invalid email address" }] — row numbers and reasons only, never values
  errors jsonb not null default '[]'::jsonb check (pg_column_size(errors) <= 32768),
  started_by uuid references public.users (id) on delete set null,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint import_runs_practice_id_id_key unique (practice_id, id)
);
create index import_runs_practice_idx on public.import_runs (practice_id, created_at desc);
create trigger import_runs_updated_at before update on public.import_runs
  for each row execute function public.set_updated_at();
create trigger import_runs_audit after insert or update or delete on public.import_runs
  for each row execute function public.audit_row_change('import_run');

-- Staged rows. They hold personal data and are deleted as soon as the run ends.
create table public.import_rows (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  run_id uuid not null,
  row_number integer not null check (row_number > 0),
  payload jsonb not null check (pg_column_size(payload) <= 8192),
  status text not null default 'pending' check (status in ('pending', 'created', 'linked', 'review', 'failed')),
  error text check (error is null or char_length(error) <= 300),
  processed_at timestamptz,
  foreign key (practice_id, run_id) references public.import_runs (practice_id, id) on delete cascade,
  unique (run_id, row_number)
);
create index import_rows_queue_idx on public.import_rows (run_id, row_number) where status = 'pending';

alter table public.import_runs enable row level security;
alter table public.import_rows enable row level security;   -- no policy: staged personal data is server-only

-- Staff see the progress and the outcome of their practice's imports; the server does the writing.
create policy import_runs_select on public.import_runs for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.import'));
-- Supabase grants new tables to the API roles by default, so every table is taken away first
-- and only the intended columns are given back.
revoke all on public.import_runs, public.import_rows from anon, authenticated;
grant select on public.import_runs to authenticated;
revoke all on public.import_rows from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Starting, advancing and finishing a run (service role only: the routes check the permission first)
-- ---------------------------------------------------------------------------
create or replace function public.start_import_run(
  p_practice_id uuid, p_file_name text, p_mapping jsonb, p_rows jsonb, p_started_by uuid
) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_run uuid; v_count integer;
begin
  v_count := jsonb_array_length(p_rows);
  if v_count = 0 then raise exception 'there is nothing to import' using errcode = '22023'; end if;
  if v_count > 20000 then raise exception 'that file has too many rows (20000 maximum)' using errcode = '22023'; end if;

  insert into public.import_runs (practice_id, file_name, mapping, total_rows, status, started_by)
  values (p_practice_id, p_file_name, coalesce(p_mapping, '{}'::jsonb), v_count, 'pending', p_started_by)
  returning id into v_run;

  insert into public.import_rows (practice_id, run_id, row_number, payload)
  select p_practice_id, v_run, (r.ord)::integer, r.value
    from jsonb_array_elements(p_rows) with ordinality as r(value, ord);

  insert into public.jobs (practice_id, type, payload, dedupe_key)
  values (p_practice_id, 'import_patients', jsonb_build_object('run_id', v_run), 'import:' || v_run);
  return v_run;
end $$;

/** The next batch of rows to work through, marked as being handled by this caller. */
create or replace function public.claim_import_rows(p_run_id uuid, p_limit integer default 50)
returns table (id uuid, row_number integer, payload jsonb)
language sql security definer set search_path = public as $$
  select r.id, r.row_number, r.payload
    from public.import_rows r
   where r.run_id = p_run_id and r.status = 'pending'
   order by r.row_number
   limit least(greatest(p_limit, 1), 200)
$$;

create or replace function public.record_import_row(p_row_id uuid, p_status text, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_run uuid;
begin
  if p_status not in ('created', 'linked', 'review', 'failed') then
    raise exception 'invalid row status' using errcode = '22023';
  end if;
  update public.import_rows
     set status = p_status, error = left(nullif(btrim(p_error), ''), 300), processed_at = now(), payload = '{}'::jsonb
   where id = p_row_id and status = 'pending'
   returning run_id into v_run;
  if v_run is null then return; end if;        -- already counted: never counted twice

  update public.import_runs
     set status = 'running',
         started_at = coalesce(started_at, now()),
         processed_rows = processed_rows + 1,
         created_count = created_count + (case when p_status = 'created' then 1 else 0 end),
         linked_count = linked_count + (case when p_status = 'linked' then 1 else 0 end),
         review_count = review_count + (case when p_status = 'review' then 1 else 0 end),
         failed_count = failed_count + (case when p_status = 'failed' then 1 else 0 end),
         errors = case
           when p_status = 'failed' and jsonb_array_length(errors) < 100
             then errors || jsonb_build_array(jsonb_build_object(
                    'row', (select row_number from public.import_rows where id = p_row_id),
                    'error', left(coalesce(btrim(p_error), 'could not be imported'), 300)))
           else errors end
   where id = v_run;
end $$;

/** Ends a run and throws the staged personal data away. */
create or replace function public.finish_import_run(p_run_id uuid, p_status text default 'completed', p_error text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.import_runs;
begin
  if p_status not in ('completed', 'failed', 'cancelled') then
    raise exception 'invalid run status' using errcode = '22023';
  end if;
  update public.import_runs
     set status = p_status, finished_at = now(),
         errors = case when p_error is null then errors
                       when jsonb_array_length(errors) < 100 then errors || jsonb_build_array(jsonb_build_object('row', 0, 'error', left(p_error, 300)))
                       else errors end
   where id = p_run_id
   returning * into r;
  if r.id is null then raise exception 'import not found' using errcode = 'P0002'; end if;
  delete from public.import_rows where run_id = p_run_id;
  return jsonb_build_object('run_id', r.id, 'status', r.status, 'created', r.created_count, 'linked', r.linked_count,
                            'review', r.review_count, 'failed', r.failed_count, 'processed', r.processed_rows, 'total', r.total_rows);
end $$;

-- Exports are recorded: who took a copy of the patient list, when, and how many rows. The data
-- itself is never copied into the log.
create or replace function public.log_export(p_practice_id uuid, p_kind text, p_count integer)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.has_practice_permission(p_practice_id, 'patients.export') then
    raise exception 'you cannot export patient data' using errcode = '42501';
  end if;
  if p_kind not in ('patients_csv') then
    raise exception 'unknown export' using errcode = '22023';
  end if;
  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (p_practice_id, auth.uid(), public.audit_actor_type(), 'patients.export', 'practice', p_practice_id,
          jsonb_build_object('kind', p_kind, 'rows', greatest(coalesce(p_count, 0), 0)));
end $$;

revoke execute on function public.log_export(uuid, text, integer) from public, anon;
grant execute on function public.log_export(uuid, text, integer) to authenticated;

revoke execute on function public.start_import_run(uuid, text, jsonb, jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.claim_import_rows(uuid, integer) from public, anon, authenticated;
revoke execute on function public.record_import_row(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.finish_import_run(uuid, text, text) from public, anon, authenticated;
