-- ---------------------------------------------------------------------------
-- Practitioner working hours per location (UI/UX backlog 9.1, 12.14)
--
-- A repeating weekly pattern and nothing more: day, start, end, per practitioner per location.
-- That answers "who is normally where, and when", which is what the booking screen and high-level
-- reporting need today.
--
-- Deliberately NOT here, and deliberately additive when they come:
--   * breaks            -> a child table keyed on this row's id
--   * dated exceptions  -> a separate table of overrides for one date
--   * effective dates   -> valid_from / valid_to columns
-- None of those rewrite the rows this table stores, so starting small costs nothing later. The
-- diary utilisation metric that would consume the richer model is deferred (backlog 6.3).
--
-- A pattern belongs to a practitioner AND a location, so the pair must already be linked: the
-- foreign key is onto practitioner_locations, which means hours cannot exist for a location the
-- practitioner does not work at, and unlinking a location takes its hours with it.
--
-- Times are local practice time, like the rest of the diary. Storing a timestamptz would be wrong:
-- "Mondays from 9" does not move when the clocks change.
-- ---------------------------------------------------------------------------

create table public.practitioner_working_hours (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  practitioner_id uuid not null,
  location_id uuid not null,
  weekday text not null check (weekday in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')),
  starts_at time not null,
  ends_at time not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint practitioner_working_hours_order check (ends_at > starts_at),
  -- One row per person, place, day and start: re-saving the same shift is a mistake, not a second
  -- shift. Two different shifts in a day (a morning and an evening list) remain possible.
  constraint practitioner_working_hours_unique unique (practitioner_id, location_id, weekday, starts_at),
  foreign key (practitioner_id, location_id)
    references public.practitioner_locations (practitioner_id, location_id) on delete cascade,
  foreign key (practice_id, practitioner_id) references public.practitioners (practice_id, id) on delete cascade
);
create index practitioner_working_hours_practice_idx
  on public.practitioner_working_hours (practice_id, practitioner_id, weekday);

create trigger practitioner_working_hours_updated_at before update on public.practitioner_working_hours
  for each row execute function public.set_updated_at();

alter table public.practitioner_working_hours enable row level security;

-- Same rules as the link itself: managed by practice.manage, read by anyone who books.
create policy practitioner_working_hours_select on public.practitioner_working_hours for select to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.view'));
create policy practitioner_working_hours_insert on public.practitioner_working_hours for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'practice.manage'));
create policy practitioner_working_hours_update on public.practitioner_working_hours for update to authenticated
  using (public.has_practice_permission(practice_id, 'practice.manage'))
  with check (public.has_practice_permission(practice_id, 'practice.manage'));
create policy practitioner_working_hours_delete on public.practitioner_working_hours for delete to authenticated
  using (public.has_practice_permission(practice_id, 'practice.manage'));

revoke all on public.practitioner_working_hours from anon, authenticated;
grant select on public.practitioner_working_hours to authenticated;
grant insert (practice_id, practitioner_id, location_id, weekday, starts_at, ends_at),
  update (weekday, starts_at, ends_at), delete
  on public.practitioner_working_hours to authenticated;
