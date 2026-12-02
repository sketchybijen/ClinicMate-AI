-- ---------------------------------------------------------------------------
-- Practitioner <-> location links (UI/UX backlog 9.1)
--
-- Staff already have this: practice_member_locations (migration 20261130000010) is a many-to-many
-- link between a practice member and the locations they work at. Practitioners did not, so a
-- multi-location practice could not record which surgery a dentist works from. This table is the
-- practitioner half, deliberately shaped like the staff one.
--
-- Many-to-many, not a column on practitioners: a dentist covering two sites is the normal case.
--
-- Deliberately NOT in this migration: working hours per practitioner and location, and effective
-- dates for changing working patterns. Backlog 9.1 asks for them, but 12.14 leaves their shape
-- open (weekly schedules, breaks, exceptions, holidays, effective dates), and 6.3 defers the diary
-- utilisation metric that was going to consume them. Guessing a shape here would mean migrating
-- real rows later, so the link lands first and the hours follow once their shape is agreed.
--
-- Managing the links needs practice.manage, matching practitioners_insert/update: the same people
-- who may create a practitioner may say where they work. Reading needs appointments.view, matching
-- practitioners_select, because the booking form shows each practitioner's locations.
-- ---------------------------------------------------------------------------

create table public.practitioner_locations (
  practice_id uuid not null,
  practitioner_id uuid not null,
  location_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (practitioner_id, location_id),
  foreign key (practice_id, practitioner_id) references public.practitioners (practice_id, id) on delete cascade,
  foreign key (practice_id, location_id) references public.locations (practice_id, id) on delete cascade
);
create index practitioner_locations_location_idx on public.practitioner_locations (location_id);

alter table public.practitioner_locations enable row level security;

create policy practitioner_locations_select on public.practitioner_locations for select to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.view'));
create policy practitioner_locations_insert on public.practitioner_locations for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'practice.manage'));
create policy practitioner_locations_delete on public.practitioner_locations for delete to authenticated
  using (public.has_practice_permission(practice_id, 'practice.manage'));

-- Column grants are an explicit allow-list, as everywhere else in this schema. There is no update
-- grant: a link is added or removed, never edited.
revoke all on public.practitioner_locations from anon, authenticated;
grant select on public.practitioner_locations to authenticated;
grant insert (practice_id, practitioner_id, location_id), delete on public.practitioner_locations to authenticated;
