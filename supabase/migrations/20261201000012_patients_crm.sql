-- Phase 2: Patient CRM (tables, RLS, grants).
--
--   * customers -> patients (a patient no longer needs a WhatsApp number); conversations and
--     appointment_requests point at patient_id.
--   * New tables: patient_contacts, patient_preferences, patient_external_ids, consent_records
--     (append-only ledger), leads, lead_activities, follow_up_tasks, audit_logs (immutable),
--     patient_match_reviews.
--   * New permission patients.delete (erasure), tasks and leads use patients.view / patients.edit.
--
-- Functions, triggers and the changes to the messaging functions are in migration 13.
--
-- Design decisions worth knowing
--   * Patients are PRACTICE-wide records. Location restrictions (practice_member_locations) apply to
--     location-scoped data such as appointments and documents, not to the patient list.
--   * Imported or synchronised contact data can never create a consent grant: consent_records only
--     accepts grants whose source is evidence of the patient's own agreement, and requires evidence.
--   * audit_logs has no foreign keys, so it outlives a deleted practice or user, and cannot be
--     updated or deleted. It records WHAT changed (field names, ids), never the values.

-- ---------------------------------------------------------------------------
-- 0. One relationship per table pair. Migration 10 added composite (practice_id, x_id) foreign keys
--    next to the original single-column ones. They enforce the same thing (the composite also pins
--    the practice), but PostgREST sees two relationships between the tables and rejects embedded
--    selects such as conversations(patients(...)) as ambiguous. Keep only the composite keys.
-- ---------------------------------------------------------------------------
alter table public.conversations drop constraint conversations_customer_id_fkey;
alter table public.messages drop constraint messages_conversation_id_fkey;
alter table public.handoffs drop constraint handoffs_conversation_id_fkey;
alter table public.appointment_requests drop constraint appointment_requests_customer_id_fkey;

-- ---------------------------------------------------------------------------
-- 1. customers -> patients
-- ---------------------------------------------------------------------------
alter table public.customers rename to patients;
alter table public.conversations rename column customer_id to patient_id;
alter table public.appointment_requests rename column customer_id to patient_id;

alter table public.patients rename constraint customers_practice_id_id_key to patients_practice_id_id_key;
alter table public.conversations rename constraint conversations_customer_same_practice to conversations_patient_same_practice;
alter table public.appointment_requests rename constraint appointment_requests_customer_same_practice to appointment_requests_patient_same_practice;
alter trigger customers_updated_at on public.patients rename to patients_updated_at;

-- A patient can exist without a WhatsApp number (created by staff, imported or synchronised).
-- The unique (practice_id, wa_id) constraint still guarantees one patient per WhatsApp number.
alter table public.patients
  alter column wa_id drop not null,
  add column first_name text check (first_name is null or char_length(first_name) between 1 and 80),
  add column last_name text check (last_name is null or char_length(last_name) between 1 and 80),
  add column preferred_name text check (preferred_name is null or char_length(preferred_name) between 1 and 80),
  add column date_of_birth date check (date_of_birth is null or date_of_birth >= date '1900-01-01'),
  -- enquiry: someone who has contacted us and is not yet a patient of record
  add column status text not null default 'enquiry' check (status in ('enquiry', 'active', 'inactive', 'archived')),
  add column source text not null default 'whatsapp' check (source in ('whatsapp', 'manual', 'csv_import', 'pms_sync')),
  add column search_text text generated always as (
    lower(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(preferred_name, '') || ' ' || coalesce(name, '')))
  ) stored,
  add constraint patients_has_identity check (
    name is not null or first_name is not null or last_name is not null or wa_id is not null
  );
create index patients_practice_status_idx on public.patients (practice_id, status);
create index patients_practice_last_name_idx on public.patients (practice_id, lower(last_name));
create index patients_practice_dob_idx on public.patients (practice_id, date_of_birth) where date_of_birth is not null;

-- ---------------------------------------------------------------------------
-- 2. Permission: erasure. Managers and organisation owners only.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description) values
  ('patients.delete', 'Erase a patient and their communications (UK GDPR erasure)');
insert into public.role_permissions (role, permission) values
  ('organisation_owner', 'patients.delete'),
  ('practice_manager', 'patients.delete');
update public.permissions set description = 'Export a patient''s data (subject access)' where key = 'patients.export';
update public.permissions set description = 'View the audit log' where key = 'audit.view';

-- ---------------------------------------------------------------------------
-- 3. Contacts (phone, mobile, email). The WhatsApp number lives on patients.wa_id and is
--    mirrored here (source 'whatsapp') so phone search and matching find the patient.
-- ---------------------------------------------------------------------------
create table public.patient_contacts (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  patient_id uuid not null,
  kind text not null check (kind in ('mobile', 'phone', 'email')),
  value text not null check (char_length(value) between 3 and 200),
  -- phones: digits with country code (44...), emails: lower case. Set by trigger, never by clients.
  normalised_value text not null check (char_length(normalised_value) between 3 and 200),
  is_primary boolean not null default false,
  label text check (label is null or char_length(label) <= 40),
  source text not null default 'manual' check (source in ('manual', 'whatsapp', 'csv_import', 'pms_sync')),
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  unique (patient_id, kind, normalised_value)
);
create unique index patient_contacts_one_primary on public.patient_contacts (patient_id, kind) where is_primary;
create index patient_contacts_lookup_idx on public.patient_contacts (practice_id, kind, normalised_value);
create trigger patient_contacts_updated_at before update on public.patient_contacts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 4. Preferences (administrative only: no clinical or health information here)
-- ---------------------------------------------------------------------------
create table public.patient_preferences (
  patient_id uuid primary key,
  practice_id uuid not null,
  preferred_channel text check (preferred_channel is null or preferred_channel in ('whatsapp', 'email', 'phone', 'sms')),
  preferred_language text check (preferred_language is null or char_length(preferred_language) <= 40),
  preferred_location_id uuid,
  contact_notes text check (contact_notes is null or char_length(contact_notes) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  foreign key (practice_id, preferred_location_id) references public.locations (practice_id, id) on delete set null (preferred_location_id)
);
create trigger patient_preferences_updated_at before update on public.patient_preferences
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. External (PMS) identifiers and sync status
-- ---------------------------------------------------------------------------
create table public.patient_external_ids (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  patient_id uuid not null,
  system text not null check (system = lower(system) and char_length(system) between 1 and 40),
  external_id text not null check (char_length(external_id) between 1 and 120),
  source_of_truth text not null default 'external' check (source_of_truth in ('clinicmate', 'external')),
  sync_status text not null default 'synced' check (sync_status in ('synced', 'pending', 'error', 'conflict')),
  last_synced_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 500),   -- never patient content
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  unique (practice_id, system, external_id),
  unique (patient_id, system)
);
create trigger patient_external_ids_updated_at before update on public.patient_external_ids
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 6. Consent ledger: append-only. The current position is the latest row per (purpose, channel).
--    A GRANT must come from evidence of the patient's own agreement, and must carry that evidence.
--    There is deliberately no import/sync source: imported contact details are never consent.
-- ---------------------------------------------------------------------------
create table public.consent_records (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  patient_id uuid not null,
  purpose text not null check (purpose in ('all_messages', 'service_messages', 'reminders', 'marketing', 'recall')),
  channel text not null check (channel in ('whatsapp', 'email', 'sms', 'phone', 'all')),
  status text not null check (status in ('granted', 'withdrawn')),
  source text not null check (source in (
    'patient_message', 'signed_form', 'online_form', 'verbal_recorded', 'email_reply',   -- may grant
    'stop_keyword', 'staff_recorded', 'system'                                           -- withdrawals only
  )),
  evidence text check (evidence is null or char_length(evidence) <= 500),
  recorded_by uuid references public.users (id) on delete set null,
  recorded_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  constraint consent_all_messages_channel check ((purpose = 'all_messages') = (channel = 'all')),
  constraint consent_grant_needs_evidence check (
    status <> 'granted'
    or (source in ('patient_message', 'signed_form', 'online_form', 'verbal_recorded', 'email_reply')
        and char_length(btrim(coalesce(evidence, ''))) >= 3)
  )
);
create index consent_records_patient_idx on public.consent_records (patient_id, purpose, channel, recorded_at desc);
create index consent_records_practice_idx on public.consent_records (practice_id, recorded_at desc);

-- ---------------------------------------------------------------------------
-- 7. Leads (enquiries) and their activity
-- ---------------------------------------------------------------------------
create table public.leads (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  patient_id uuid not null,
  location_id uuid,
  interest text check (interest is null or char_length(interest) <= 200),
  source text not null default 'manual' check (source in ('whatsapp', 'phone', 'walk_in', 'website', 'referral', 'manual', 'other')),
  status text not null default 'new' check (status in ('new', 'contacted', 'awaiting_patient', 'booked', 'lost', 'closed')),
  assigned_to uuid references public.users (id) on delete set null,
  last_contact_at timestamptz,
  closed_at timestamptz,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  foreign key (practice_id, location_id) references public.locations (practice_id, id) on delete set null (location_id),
  unique (practice_id, id)
);
create index leads_practice_status_idx on public.leads (practice_id, status, created_at desc);
create index leads_patient_idx on public.leads (patient_id);
create trigger leads_updated_at before update on public.leads
  for each row execute function public.set_updated_at();

create table public.lead_activities (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  lead_id uuid not null,
  kind text not null check (kind in ('note', 'call', 'message', 'status_change', 'assignment', 'appointment_request')),
  body text check (body is null or char_length(body) <= 1000),     -- administrative notes: no clinical information
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (practice_id, lead_id) references public.leads (practice_id, id) on delete cascade
);
create index lead_activities_lead_idx on public.lead_activities (lead_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 8. Follow-up tasks (staff work queue; automations add idempotent tasks in Phase 5)
-- ---------------------------------------------------------------------------
create table public.follow_up_tasks (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null,
  patient_id uuid,
  lead_id uuid,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  description text check (description is null or char_length(description) <= 1000),
  kind text not null default 'manual' check (kind in ('manual', 'unanswered_enquiry', 'treatment_follow_up', 'recall', 'cancellation_follow_up', 'appointment_request', 'handover', 'other')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high')),
  status text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  due_at timestamptz,
  assigned_to uuid references public.users (id) on delete set null,
  created_by uuid references public.users (id) on delete set null,
  completed_by uuid references public.users (id) on delete set null,
  completed_at timestamptz,
  -- Makes creation idempotent: the same trigger can never create the same task twice.
  dedupe_key text check (dedupe_key is null or char_length(dedupe_key) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  foreign key (practice_id, lead_id) references public.leads (practice_id, id) on delete cascade
);
create unique index follow_up_tasks_dedupe on public.follow_up_tasks (practice_id, dedupe_key) where dedupe_key is not null;
create index follow_up_tasks_queue_idx on public.follow_up_tasks (practice_id, status, due_at);
create index follow_up_tasks_patient_idx on public.follow_up_tasks (patient_id) where patient_id is not null;
create trigger follow_up_tasks_updated_at before update on public.follow_up_tasks
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 9. Audit log. No foreign keys on purpose (it must survive deleted practices and users).
--    Never stores values: only which fields changed and which ids were involved.
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid,
  actor_user_id uuid,
  actor_type text not null check (actor_type in ('user', 'system', 'ai')),
  action text not null check (char_length(action) between 3 and 80),
  entity_type text not null check (char_length(entity_type) between 1 and 60),
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb check (pg_column_size(metadata) <= 4096),
  created_at timestamptz not null default now()
);
create index audit_logs_practice_idx on public.audit_logs (practice_id, created_at desc);
create index audit_logs_entity_idx on public.audit_logs (practice_id, entity_type, entity_id, created_at desc);
create index audit_logs_actor_idx on public.audit_logs (practice_id, actor_user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 10. Match reviews: uncertain matches between an incoming record (import, sync) and existing
--     patients wait here for a person. Nothing is created or changed until a person decides.
-- ---------------------------------------------------------------------------
create table public.patient_match_reviews (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  source text not null check (source in ('csv_import', 'pms_sync', 'manual')),
  -- The normalised incoming record (personal data). Cleared when the review is resolved.
  incoming jsonb,
  -- [{ "patient_id": uuid, "score": number, "reasons": [text] }]
  candidates jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'linked', 'created', 'dismissed')),
  resolved_patient_id uuid,
  resolved_by uuid references public.users (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (practice_id, resolved_patient_id) references public.patients (practice_id, id) on delete set null (resolved_patient_id),
  constraint review_pending_has_incoming check (status <> 'pending' or incoming is not null)
);
create index patient_match_reviews_queue_idx on public.patient_match_reviews (practice_id, status, created_at);

-- ---------------------------------------------------------------------------
-- 11. RLS
-- ---------------------------------------------------------------------------
alter table public.patient_contacts enable row level security;
alter table public.patient_preferences enable row level security;
alter table public.patient_external_ids enable row level security;
alter table public.consent_records enable row level security;
alter table public.leads enable row level security;
alter table public.lead_activities enable row level security;
alter table public.follow_up_tasks enable row level security;
alter table public.audit_logs enable row level security;
alter table public.patient_match_reviews enable row level security;

drop policy customers_select on public.patients;
create policy patients_select on public.patients for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
-- Creation goes through upsert_patient_from_payload() (duplicate-aware); users edit demographics directly.
create policy patients_update on public.patients for update to authenticated
  using (public.has_practice_permission(practice_id, 'patients.edit'))
  with check (public.has_practice_permission(practice_id, 'patients.edit'));

create policy patient_contacts_select on public.patient_contacts for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
create policy patient_contacts_insert on public.patient_contacts for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'patients.edit'));
create policy patient_contacts_update on public.patient_contacts for update to authenticated
  using (public.has_practice_permission(practice_id, 'patients.edit'))
  with check (public.has_practice_permission(practice_id, 'patients.edit'));
create policy patient_contacts_delete on public.patient_contacts for delete to authenticated
  using (public.has_practice_permission(practice_id, 'patients.edit'));

create policy patient_preferences_select on public.patient_preferences for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
create policy patient_preferences_insert on public.patient_preferences for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'patients.edit'));
create policy patient_preferences_update on public.patient_preferences for update to authenticated
  using (public.has_practice_permission(practice_id, 'patients.edit'))
  with check (public.has_practice_permission(practice_id, 'patients.edit'));

create policy patient_external_ids_select on public.patient_external_ids for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));

create policy consent_records_select on public.consent_records for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));

create policy leads_select on public.leads for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
create policy leads_insert on public.leads for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'patients.edit'));
create policy leads_update on public.leads for update to authenticated
  using (public.has_practice_permission(practice_id, 'patients.edit'))
  with check (public.has_practice_permission(practice_id, 'patients.edit'));

create policy lead_activities_select on public.lead_activities for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
create policy lead_activities_insert on public.lead_activities for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'patients.edit'));

create policy follow_up_tasks_select on public.follow_up_tasks for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
create policy follow_up_tasks_insert on public.follow_up_tasks for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'patients.edit'));
create policy follow_up_tasks_update on public.follow_up_tasks for update to authenticated
  using (public.has_practice_permission(practice_id, 'patients.edit'))
  with check (public.has_practice_permission(practice_id, 'patients.edit'));

create policy audit_logs_select on public.audit_logs for select to authenticated
  using (practice_id is not null and public.has_practice_permission(practice_id, 'audit.view'));

create policy patient_match_reviews_select on public.patient_match_reviews for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));

-- ---------------------------------------------------------------------------
-- 12. Grants. New tables start closed; users get only the columns they may touch.
-- ---------------------------------------------------------------------------
revoke all on public.patient_contacts, public.patient_preferences, public.patient_external_ids,
  public.consent_records, public.leads, public.lead_activities, public.follow_up_tasks,
  public.audit_logs, public.patient_match_reviews from anon, authenticated;

grant select on public.patient_contacts, public.patient_preferences, public.patient_external_ids,
  public.consent_records, public.leads, public.lead_activities, public.follow_up_tasks,
  public.audit_logs, public.patient_match_reviews to authenticated;

-- patients: demographics only. wa_id, opted_out, source and practice_id are never user-writable;
-- opt-out changes go through the consent ledger.
revoke update on public.patients from authenticated;
grant update (first_name, last_name, preferred_name, date_of_birth, status) on public.patients to authenticated;

grant insert (practice_id, patient_id, kind, value, is_primary, label), update (value, is_primary, label), delete
  on public.patient_contacts to authenticated;
grant insert (practice_id, patient_id, preferred_channel, preferred_language, preferred_location_id, contact_notes),
  update (preferred_channel, preferred_language, preferred_location_id, contact_notes)
  on public.patient_preferences to authenticated;
grant insert (practice_id, patient_id, location_id, interest, source, assigned_to),
  update (location_id, interest, status, assigned_to, last_contact_at)
  on public.leads to authenticated;
grant insert (practice_id, lead_id, kind, body) on public.lead_activities to authenticated;
grant insert (practice_id, patient_id, lead_id, title, description, kind, priority, due_at, assigned_to),
  update (title, description, priority, status, due_at, assigned_to)
  on public.follow_up_tasks to authenticated;
