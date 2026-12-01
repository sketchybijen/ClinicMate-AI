-- Phase 6: practitioners, appointments (calendar), day-before reminders.
--
-- This is the practice's own appointment book. It is NOT a practice-management-system sync (Phase 7 adapters).
-- Appointments hold administrative details only: no clinical notes, no treatment detail.
--
-- Reminders: one per appointment, due at 06:00 UK time on the day before. They are sent by the job queue, only
-- when can_contact(patient, channel, 'reminders') allows it, by email (verified practice address) or by WhatsApp
-- (only while the 24-hour window is open: approved templates are not built). Otherwise a task is raised so staff
-- can phone the patient. Nothing is ever sent for a cancelled or moved appointment.

-- ---------------------------------------------------------------------------
-- 1. Practitioners (whose diary an appointment sits in)
-- ---------------------------------------------------------------------------
create table public.practitioners (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  user_id uuid references public.users (id) on delete set null,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  kind text not null default 'dentist' check (kind in ('dentist', 'hygienist', 'therapist', 'nurse', 'other')),
  colour text not null default '#2563eb' check (colour ~ '^#[0-9a-fA-F]{6}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint practitioners_practice_id_id_key unique (practice_id, id)
);
create index practitioners_practice_idx on public.practitioners (practice_id, is_active);
create trigger practitioners_updated_at before update on public.practitioners
  for each row execute function public.set_updated_at();
create trigger practitioners_audit after insert or update or delete on public.practitioners
  for each row execute function public.audit_row_change('practitioner');

-- ---------------------------------------------------------------------------
-- 2. Appointments
-- ---------------------------------------------------------------------------
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  location_id uuid not null,
  patient_id uuid not null,
  practitioner_id uuid,
  appointment_type text not null default 'check_up'
    check (appointment_type in ('check_up', 'hygiene', 'consultation', 'treatment', 'emergency', 'follow_up', 'other')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')),
  source text not null default 'staff' check (source in ('staff', 'request', 'pms_sync')),
  request_id uuid references public.appointment_requests (id) on delete set null,
  notes text check (notes is null or char_length(notes) <= 500),            -- administrative only
  cancel_reason text check (cancel_reason is null or char_length(cancel_reason) <= 200),
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, location_id) references public.locations (practice_id, id),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  foreign key (practice_id, practitioner_id) references public.practitioners (practice_id, id),
  constraint appointments_practice_id_id_key unique (practice_id, id),
  constraint appointments_time_order check (ends_at > starts_at and ends_at <= starts_at + interval '8 hours')
);
create index appointments_calendar_idx on public.appointments (practice_id, location_id, starts_at);
create index appointments_practitioner_idx on public.appointments (practitioner_id, starts_at) where practitioner_id is not null;
create index appointments_patient_idx on public.appointments (patient_id, starts_at desc);
create trigger appointments_updated_at before update on public.appointments
  for each row execute function public.set_updated_at();
create trigger appointments_audit after insert or update or delete on public.appointments
  for each row execute function public.audit_row_change('appointment');

-- ---------------------------------------------------------------------------
-- 3. Reminders (server-owned)
-- ---------------------------------------------------------------------------
create table public.appointment_reminders (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  appointment_id uuid not null,
  for_starts_at timestamptz not null,
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'queued', 'skipped')),
  skip_reason text check (skip_reason is null or char_length(skip_reason) <= 80),
  channel text check (channel is null or channel in ('whatsapp', 'email')),
  message_id uuid references public.messages (id) on delete set null,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (practice_id, appointment_id) references public.appointments (practice_id, id) on delete cascade,
  unique (appointment_id, for_starts_at)
);
create index appointment_reminders_due_idx on public.appointment_reminders (due_at) where status = 'pending';

-- ---------------------------------------------------------------------------
-- 4. RLS and grants
-- ---------------------------------------------------------------------------
alter table public.practitioners enable row level security;
alter table public.appointments enable row level security;
alter table public.appointment_reminders enable row level security;

create policy practitioners_select on public.practitioners for select to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.view'));
create policy practitioners_insert on public.practitioners for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'practice.manage'));
create policy practitioners_update on public.practitioners for update to authenticated
  using (public.has_practice_permission(practice_id, 'practice.manage'))
  with check (public.has_practice_permission(practice_id, 'practice.manage'));

create policy appointments_select on public.appointments for select to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.view') and public.can_access_location(location_id));
create policy appointments_insert on public.appointments for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'appointments.manage') and public.can_access_location(location_id));
create policy appointments_update on public.appointments for update to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.manage') and public.can_access_location(location_id))
  with check (public.has_practice_permission(practice_id, 'appointments.manage') and public.can_access_location(location_id));
-- No delete policy: appointments are cancelled, never erased.

create policy appointment_reminders_select on public.appointment_reminders for select to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.view'));

-- Supabase grants new tables to the API roles by default, so every table is taken away first
-- and only the intended columns are given back.
revoke all on public.practitioners, public.appointments, public.appointment_reminders from anon, authenticated;
grant select on public.practitioners, public.appointments, public.appointment_reminders to authenticated;
grant insert (practice_id, user_id, display_name, kind, colour, is_active) on public.practitioners to authenticated;
grant update (user_id, display_name, kind, colour, is_active) on public.practitioners to authenticated;
grant insert (practice_id, location_id, patient_id, practitioner_id, appointment_type, starts_at, ends_at, status, request_id, notes)
  on public.appointments to authenticated;
grant update (location_id, practitioner_id, appointment_type, starts_at, ends_at, status, notes, cancel_reason)
  on public.appointments to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Guards: who made it, valid links, no double-booking a practitioner
-- ---------------------------------------------------------------------------
create or replace function public.appointments_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(new.created_by, auth.uid());
    if new.request_id is not null then
      new.source := 'request';
      if not exists (select 1 from public.appointment_requests r
                      where r.id = new.request_id and r.practice_id = new.practice_id and r.patient_id = new.patient_id) then
        raise exception 'that appointment request does not belong to this patient and practice' using errcode = '23514';
      end if;
    end if;
  else
    if new.practice_id is distinct from old.practice_id or new.patient_id is distinct from old.patient_id then
      raise exception 'an appointment cannot move to another patient or practice' using errcode = '42501';
    end if;
  end if;

  if new.practitioner_id is not null and new.status in ('scheduled', 'confirmed') then
    if not exists (select 1 from public.practitioners where id = new.practitioner_id and practice_id = new.practice_id and is_active) then
      raise exception 'that practitioner is not available in this practice' using errcode = '23514';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(new.practitioner_id::text, 0));
    if exists (select 1 from public.appointments a
                where a.practitioner_id = new.practitioner_id and a.status in ('scheduled', 'confirmed')
                  and a.id is distinct from new.id
                  and a.starts_at < new.ends_at and a.ends_at > new.starts_at) then
      raise exception 'that practitioner already has an appointment at that time' using errcode = '23P01';
    end if;
  end if;
  return new;
end $$;
create trigger appointments_before_write before insert or update on public.appointments
  for each row execute function public.appointments_before_write();

-- ---------------------------------------------------------------------------
-- 6. After a write: reminders follow the appointment, a request is marked confirmed,
--    a cancellation or missed appointment raises one follow-up task.
-- ---------------------------------------------------------------------------
create or replace function public.reminder_due_at(p_starts_at timestamptz)
returns timestamptz language sql immutable set search_path = public as $$
  select (((p_starts_at at time zone 'Europe/London')::date - 1) + time '06:00') at time zone 'Europe/London'
$$;

create or replace function public.appointments_after_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_due timestamptz; v_old_status text; v_old_start timestamptz;
begin
  if tg_op = 'UPDATE' then v_old_status := old.status; v_old_start := old.starts_at; end if;
  if new.status not in ('scheduled', 'confirmed') then
    update public.appointment_reminders set status = 'skipped', skip_reason = 'appointment_' || new.status, processed_at = now()
     where appointment_id = new.id and status = 'pending';
  elsif tg_op = 'INSERT' or new.starts_at is distinct from v_old_start or v_old_status not in ('scheduled', 'confirmed') then
    update public.appointment_reminders set status = 'skipped', skip_reason = 'rescheduled', processed_at = now()
     where appointment_id = new.id and status = 'pending' and for_starts_at <> new.starts_at;
    if new.starts_at > now() then
      v_due := greatest(public.reminder_due_at(new.starts_at), now());
      insert into public.appointment_reminders (practice_id, appointment_id, for_starts_at, due_at, status, skip_reason, processed_at)
      values (new.practice_id, new.id, new.starts_at, v_due,
              case when new.starts_at < now() + interval '2 hours' then 'skipped' else 'pending' end,
              case when new.starts_at < now() + interval '2 hours' then 'too_late' end,
              case when new.starts_at < now() + interval '2 hours' then now() end)
      on conflict (appointment_id, for_starts_at) do nothing;
    end if;
  end if;

  if tg_op = 'INSERT' and new.request_id is not null then
    update public.appointment_requests set status = 'CONFIRMED' where id = new.request_id and practice_id = new.practice_id;
  end if;

  if tg_op = 'UPDATE' and new.status in ('cancelled', 'no_show') and v_old_status is distinct from new.status then
    insert into public.follow_up_tasks (practice_id, patient_id, title, description, kind, priority, due_at, dedupe_key)
    values (new.practice_id, new.patient_id,
            case new.status when 'cancelled' then 'Follow up a cancelled appointment' else 'Follow up a missed appointment' end,
            'Offer to rebook. Check the patient has not asked us to stop messaging before contacting them.',
            'cancellation_follow_up', 'normal', now(), 'apptstatus:' || new.id || ':' || new.status)
    on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
  end if;
  return new;
end $$;
create trigger appointments_after_write after insert or update on public.appointments
  for each row execute function public.appointments_after_write();

-- ---------------------------------------------------------------------------
-- 7. Reminder engine (service role only)
-- ---------------------------------------------------------------------------
-- Finds reminders that are due and puts one job per reminder on the queue (idempotent).
create or replace function public.run_reminders()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_enqueued integer := 0; v_skipped integer := 0; n integer; r record;
begin
  for r in
    select rem.id, rem.practice_id, a.starts_at, a.status
      from public.appointment_reminders rem
      join public.appointments a on a.id = rem.appointment_id
     where rem.status = 'pending' and rem.due_at <= now()
     order by rem.due_at limit 500
  loop
    if r.status not in ('scheduled', 'confirmed') or r.starts_at < now() + interval '1 hour' then
      update public.appointment_reminders set status = 'skipped', processed_at = now(),
             skip_reason = case when r.status not in ('scheduled', 'confirmed') then 'appointment_' || r.status else 'too_late' end
       where id = r.id;
      v_skipped := v_skipped + 1;
    else
      insert into public.jobs (practice_id, type, payload, dedupe_key)
      values (r.practice_id, 'send_appointment_reminder', jsonb_build_object('reminder_id', r.id), 'reminder:' || r.id)
      on conflict (dedupe_key) do nothing;
      get diagnostics n = row_count; v_enqueued := v_enqueued + n;
    end if;
  end loop;
  return jsonb_build_object('enqueued', v_enqueued, 'skipped', v_skipped);
end $$;

-- Decides how (and whether) to remind. Marks the reminder skipped and raises a phone-call task when no channel is allowed.
create or replace function public.prepare_reminder(p_reminder_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  rem public.appointment_reminders; a public.appointments; p public.patients;
  v_channel text; v_conversation uuid; v_location public.locations; v_practice text;
begin
  select * into rem from public.appointment_reminders where id = p_reminder_id;
  if not found then return jsonb_build_object('action', 'skip', 'reason', 'missing'); end if;
  if rem.status <> 'pending' then return jsonb_build_object('action', 'skip', 'reason', 'already_processed'); end if;
  select * into a from public.appointments where id = rem.appointment_id;
  if a.status not in ('scheduled', 'confirmed') or a.starts_at <> rem.for_starts_at or a.starts_at < now() + interval '1 hour' then
    update public.appointment_reminders set status = 'skipped', skip_reason = 'no_longer_needed', processed_at = now() where id = rem.id;
    return jsonb_build_object('action', 'skip', 'reason', 'no_longer_needed');
  end if;
  select * into p from public.patients where id = a.patient_id;
  select * into v_location from public.locations where id = a.location_id;
  select name into v_practice from public.practices where id = a.practice_id;

  if (public.can_contact(a.patient_id, 'email', 'reminders') ->> 'allowed')::boolean
     and exists (select 1 from public.email_accounts e where e.practice_id = a.practice_id and e.domain_status = 'verified' and e.status <> 'disconnected') then
    v_channel := 'email';
  elsif (public.can_contact(a.patient_id, 'whatsapp', 'reminders') ->> 'allowed')::boolean
     and exists (select 1 from public.conversations c where c.practice_id = a.practice_id and c.patient_id = a.patient_id
                  and c.channel = 'whatsapp' and c.last_inbound_at > now() - interval '24 hours') then
    v_channel := 'whatsapp';
  end if;

  if v_channel is null then
    update public.appointment_reminders set status = 'skipped', skip_reason = 'no_channel', processed_at = now() where id = rem.id;
    insert into public.follow_up_tasks (practice_id, patient_id, title, description, kind, priority, due_at, dedupe_key)
    values (a.practice_id, a.patient_id, 'Remind a patient of their appointment by phone',
            'We could not send an automatic reminder (no allowed channel). Phone only if they have not asked us to stop contacting them.',
            'other', 'normal', a.starts_at - interval '3 hours', 'remindcall:' || a.id || ':' || extract(epoch from a.starts_at)::bigint)
    on conflict (practice_id, dedupe_key) where dedupe_key is not null do nothing;
    return jsonb_build_object('action', 'skip', 'reason', 'no_channel');
  end if;

  insert into public.conversations (practice_id, patient_id, channel, subject)
  values (a.practice_id, a.patient_id, v_channel, case when v_channel = 'email' then 'Your appointment' end)
  on conflict (practice_id, patient_id, channel) do update set updated_at = now()
  returning id into v_conversation;

  return jsonb_build_object('action', 'send', 'channel', v_channel, 'conversation_id', v_conversation,
    'first_name', p.first_name, 'starts_at', a.starts_at, 'location_name', v_location.name,
    'location_phone', v_location.phone, 'practice_name', v_practice);
end $$;

create or replace function public.queue_reminder_message(p_reminder_id uuid, p_conversation_id uuid, p_body text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare rem public.appointment_reminders; v_channel text; v_result jsonb;
begin
  select * into rem from public.appointment_reminders where id = p_reminder_id for update;
  if not found or rem.status <> 'pending' then return jsonb_build_object('duplicate', true); end if;
  select channel into v_channel from public.conversations where id = p_conversation_id and practice_id = rem.practice_id;
  if v_channel is null then raise exception 'conversation not found for this practice' using errcode = 'P0002'; end if;
  v_result := public.queue_outbound_message(rem.practice_id, p_conversation_id, p_body, 'system', null, null, null);
  update public.appointment_reminders
     set status = 'queued', channel = v_channel, message_id = (v_result ->> 'message_id')::uuid, processed_at = now()
   where id = rem.id;
  return v_result;
end $$;

revoke execute on function public.run_reminders() from public, anon, authenticated;
revoke execute on function public.prepare_reminder(uuid) from public, anon, authenticated;
revoke execute on function public.queue_reminder_message(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.appointments_before_write() from public, anon, authenticated;
revoke execute on function public.appointments_after_write() from public, anon, authenticated;
revoke execute on function public.reminder_due_at(timestamptz) from public, anon;
grant execute on function public.reminder_due_at(timestamptz) to authenticated;
