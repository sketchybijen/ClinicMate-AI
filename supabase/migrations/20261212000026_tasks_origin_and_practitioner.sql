-- ---------------------------------------------------------------------------
-- Tasks: origin, and assignment to a practitioner (UI/UX backlog 7.1, 7.2, 12.9)
--
-- 1. origin
--
-- Backlog 7.1 opens every task kind to staff, including kinds only the automation engine used to
-- write ('unanswered_enquiry', 'new_lead' and so on). That breaks the only thing that currently
-- tells the two apart: until now, kind was a usable proxy for "who created this". 7.1 also
-- requires the distinction be preserved for reporting and audit, so it needs to be recorded
-- explicitly rather than inferred.
--
-- Existing rows are backfilled from dedupe_key, which only the automation engine sets.
--
-- 2. assigned_practitioner_id
--
-- Backlog 7.2 asks for assignment to staff users AND to practitioners, with separate selectors so
-- the two identity types are not confused (12.9 left the schema approach open). They are genuinely
-- different things: practitioners are diary owners and need not have a login at all, while
-- assigned_to is a user who signs in. Two columns, not one polymorphic column, so each keeps its
-- own foreign key and neither can hold the other's id.
--
-- A task may carry both (a dentist's task that the practice manager is chasing), or neither.
-- ---------------------------------------------------------------------------

alter table public.follow_up_tasks
  add column origin text not null default 'staff' check (origin in ('staff', 'automation')),
  add column assigned_practitioner_id uuid;

-- Only the automation engine writes dedupe_key, so it identifies the rows it created.
update public.follow_up_tasks set origin = 'automation' where dedupe_key is not null;

-- The column list on SET NULL matters: without it Postgres nulls every column of the key,
-- including practice_id, which is NOT NULL — so removing a practitioner would fail outright.
-- Removing a practitioner must drop the assignment, never the task.
alter table public.follow_up_tasks
  add constraint follow_up_tasks_practitioner_fk
    foreign key (practice_id, assigned_practitioner_id)
    references public.practitioners (practice_id, id)
    on delete set null (assigned_practitioner_id);

create index follow_up_tasks_practitioner_idx on public.follow_up_tasks (assigned_practitioner_id)
  where assigned_practitioner_id is not null;

-- Grants are additive per column, so this only opens the new assignment column. origin is
-- deliberately NOT granted: a staff member must not be able to file their own task as an
-- automation's, which would corrupt the reporting 7.1 asks us to preserve. Nor is dedupe_key,
-- which the existing allow-list already withholds.
grant insert (assigned_practitioner_id), update (assigned_practitioner_id)
  on public.follow_up_tasks to authenticated;

-- origin is derived, not supplied. Only the automation engine sets dedupe_key (it is not granted
-- to browser sessions), so it is the honest signal for who created a row, and deriving it here
-- means the engine's own inserts need no change.
create or replace function public.follow_up_tasks_set_origin()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.origin := case when new.dedupe_key is not null then 'automation' else 'staff' end;
  return new;
end $$;
revoke execute on function public.follow_up_tasks_set_origin() from public, anon, authenticated;
create trigger follow_up_tasks_origin before insert on public.follow_up_tasks
  for each row execute function public.follow_up_tasks_set_origin();

-- A practitioner assignee must be active: assigning work to a retired diary hides it from everyone.
-- The tenant match is already guaranteed by the composite foreign key above.
create or replace function public.check_practitioner_assignee()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_practitioner_id is not null
     and (tg_op = 'INSERT' or new.assigned_practitioner_id is distinct from old.assigned_practitioner_id) then
    if not exists (select 1 from public.practitioners p
                   where p.id = new.assigned_practitioner_id and p.practice_id = new.practice_id and p.is_active) then
      raise exception 'that practitioner is not active in this practice' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.check_practitioner_assignee() from public, anon, authenticated;
create trigger follow_up_tasks_practitioner_assignee before insert or update on public.follow_up_tasks
  for each row execute function public.check_practitioner_assignee();
