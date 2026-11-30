-- Dental tenancy foundation.
--
-- The product moves from beauty salons to UK private dental practices and small groups:
--
--   Organisation (the group / legal owner)
--     └─ Practice (a dental practice: its own patients, WhatsApp number, knowledge)
--         └─ Location (a physical site: address, phone, opening hours)
--
-- What this migration does
--   1. Reference data: roles, permissions, role_permissions (the permission matrix is DATA).
--   2. New tables: organisations, organisation_members, locations, practice_member_locations.
--   3. Renames salons -> practices, salon_members -> practice_members, salon_settings ->
--      practice_settings and every salon_id column -> practice_id, then backfills existing rows
--      (one organisation and one primary location per existing practice).
--   4. Replaces the three-role model (owner/admin/staff) with permission-based RLS.
--   5. Adds tenant-scoped (composite) foreign keys so a row can never point at another
--      practice's row.
--
-- Functions that mention salon_id are recreated in the next migration (20261130000011).
-- Migrations 1-9 are never edited: a Supabase project may already have them applied.

-- ---------------------------------------------------------------------------
-- 1. Roles and permissions (reference data; writable only by migrations)
-- ---------------------------------------------------------------------------
create table public.roles (
  key text primary key,
  label text not null,
  scope text not null check (scope in ('organisation', 'practice')),
  description text not null,
  sort_order integer not null default 0
);

create table public.permissions (
  key text primary key,
  description text not null
);

create table public.role_permissions (
  role text not null references public.roles (key) on delete cascade,
  permission text not null references public.permissions (key) on delete cascade,
  primary key (role, permission)
);

insert into public.roles (key, label, scope, description, sort_order) values
  ('organisation_owner', 'Organisation owner', 'organisation', 'Owns the group. Full access to every practice and location in the organisation.', 1),
  ('practice_manager',   'Practice manager',   'practice',     'Runs a practice day to day: team, knowledge, automations, integrations.', 2),
  ('dentist',            'Dentist',            'practice',     'Clinician. Reads patient and conversation context; clinical documents.', 3),
  ('receptionist',       'Receptionist',       'practice',     'Front desk: inbox, patients, appointment coordination.', 4),
  ('admin_staff',        'Administrative staff', 'practice',   'Back office: patient records and administrative documents.', 5);

insert into public.permissions (key, description) values
  ('organisation.manage',  'Rename the organisation and create practices'),
  ('practice.manage',      'Practice settings, AI switch, notification and retention settings'),
  ('members.manage',       'Add, change and remove practice team members and their location access'),
  ('locations.manage',     'Create and edit locations'),
  ('knowledge.view',       'Read practice knowledge, including drafts'),
  ('knowledge.edit',       'Create and edit knowledge drafts'),
  ('knowledge.publish',    'Publish knowledge so the AI can use it'),
  ('conversations.view',   'Read conversations and messages'),
  ('conversations.reply',  'Send replies to patients'),
  ('conversations.manage', 'Pause/resume AI, assign and resolve conversations'),
  ('patients.view',        'View patient records'),
  ('patients.edit',        'Create and edit patient records'),
  ('patients.export',      'Export patient data (reserved: Phase 2)'),
  ('appointments.view',    'View appointments and requests'),
  ('appointments.manage',  'Confirm, reschedule and cancel appointments'),
  ('documents.view',       'View non-clinical patient documents (reserved: Phase 7)'),
  ('documents.upload',     'Upload patient documents (reserved: Phase 7)'),
  ('documents.clinical',   'View and upload clinical documents and imaging references (reserved: Phase 7)'),
  ('automations.manage',   'Create and change follow-up automations (reserved: Phase 5)'),
  ('integrations.manage',  'Configure integrations and imports (reserved: Phase 7)'),
  ('audit.view',           'View audit logs (reserved: Phase 2)');

-- Organisation owner: everything.
insert into public.role_permissions (role, permission)
  select 'organisation_owner', key from public.permissions;

-- Practice manager: everything at practice level (not organisation-level administration).
insert into public.role_permissions (role, permission)
  select 'practice_manager', key from public.permissions where key <> 'organisation.manage';

insert into public.role_permissions (role, permission) values
  ('dentist', 'knowledge.view'),
  ('dentist', 'conversations.view'),
  ('dentist', 'patients.view'),
  ('dentist', 'patients.edit'),
  ('dentist', 'appointments.view'),
  ('dentist', 'documents.view'),
  ('dentist', 'documents.upload'),
  ('dentist', 'documents.clinical'),

  ('receptionist', 'knowledge.view'),
  ('receptionist', 'conversations.view'),
  ('receptionist', 'conversations.reply'),
  ('receptionist', 'conversations.manage'),
  ('receptionist', 'patients.view'),
  ('receptionist', 'patients.edit'),
  ('receptionist', 'appointments.view'),
  ('receptionist', 'appointments.manage'),
  ('receptionist', 'documents.view'),
  ('receptionist', 'documents.upload'),

  ('admin_staff', 'knowledge.view'),
  ('admin_staff', 'conversations.view'),
  ('admin_staff', 'patients.view'),
  ('admin_staff', 'patients.edit'),
  ('admin_staff', 'appointments.view'),
  ('admin_staff', 'documents.view'),
  ('admin_staff', 'documents.upload');

-- ---------------------------------------------------------------------------
-- 2. Organisations
-- ---------------------------------------------------------------------------
create table public.organisations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger organisations_updated_at before update on public.organisations
  for each row execute function public.set_updated_at();

create table public.organisation_members (
  id uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  role text not null default 'organisation_owner' references public.roles (key),
  created_at timestamptz not null default now(),
  constraint organisation_members_role_check check (role = 'organisation_owner'),
  unique (organisation_id, user_id)
);
create index organisation_members_user_idx on public.organisation_members (user_id);

-- ---------------------------------------------------------------------------
-- 3. salons -> practices. Existing rows keep their ids.
-- ---------------------------------------------------------------------------
alter table public.salons rename to practices;
alter table public.salon_members rename to practice_members;
alter table public.salon_settings rename to practice_settings;

alter table public.practice_members rename column salon_id to practice_id;
alter table public.practice_settings rename column salon_id to practice_id;
alter table public.whatsapp_accounts rename column salon_id to practice_id;
alter table public.customers rename column salon_id to practice_id;
alter table public.conversations rename column salon_id to practice_id;
alter table public.messages rename column salon_id to practice_id;
alter table public.services rename column salon_id to practice_id;
alter table public.faqs rename column salon_id to practice_id;
alter table public.appointment_requests rename column salon_id to practice_id;
alter table public.handoffs rename column salon_id to practice_id;
alter table public.webhook_events rename column salon_id to practice_id;
alter table public.jobs rename column salon_id to practice_id;
alter table public.knowledge_entries rename column salon_id to practice_id;

alter trigger salons_updated_at on public.practices rename to practices_updated_at;
alter trigger salon_settings_updated_at on public.practice_settings rename to practice_settings_updated_at;
alter index public.salon_members_user_idx rename to practice_members_user_idx;
alter index public.messages_salon_idx rename to messages_practice_idx;
alter index public.services_salon_idx rename to services_practice_idx;
alter index public.faqs_salon_idx rename to faqs_practice_idx;
alter index public.appointment_requests_salon_idx rename to appointment_requests_practice_idx;
alter index public.handoffs_salon_idx rename to handoffs_practice_idx;
alter index public.knowledge_entries_salon_idx rename to knowledge_entries_practice_idx;

-- Every practice belongs to an organisation. Existing practices each get their own
-- organisation (sharing the practice's id, so the backfill needs no mapping table).
alter table public.practices add column organisation_id uuid references public.organisations (id) on delete cascade;
insert into public.organisations (id, name) select id, name from public.practices;
update public.practices set organisation_id = id;
alter table public.practices alter column organisation_id set not null;
create index practices_organisation_idx on public.practices (organisation_id);

-- ---------------------------------------------------------------------------
-- 4. Locations: where the address, phone and opening hours now live.
--    Each practice has exactly one primary location. The primary location's content is
--    knowledge shown to patients and changes only through publish_knowledge().
-- ---------------------------------------------------------------------------
create table public.locations (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  is_primary boolean not null default false,
  is_active boolean not null default true,
  address_line1 text check (address_line1 is null or char_length(address_line1) <= 120),
  address_line2 text check (address_line2 is null or char_length(address_line2) <= 120),
  city text check (city is null or char_length(city) <= 80),
  postcode text,
  phone text,
  email text,
  website text,
  -- { "mon": {"open":"09:00","close":"17:30"} | {"closed":true}, ... }
  opening_hours jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Target of composite foreign keys: guarantees a child row and its location share a practice.
  constraint locations_practice_id_id_key unique (practice_id, id)
);
create unique index locations_one_primary_per_practice on public.locations (practice_id) where is_primary;
create unique index locations_name_per_practice on public.locations (practice_id, lower(name));
create trigger locations_updated_at before update on public.locations
  for each row execute function public.set_updated_at();

insert into public.locations
  (practice_id, name, is_primary, address_line1, address_line2, city, postcode, phone, email, website, opening_hours)
select id, name, true, address_line1, address_line2, city, postcode, phone, email, website, opening_hours
from public.practices;

-- Format checks are added NOT VALID after the backfill: pre-existing development rows may not
-- satisfy them, but every new or updated row is checked.
alter table public.locations
  add constraint locations_postcode_format check (
    postcode is null or postcode ~ '^([A-Z]{1,2}[0-9][A-Z0-9]? [0-9][A-Z]{2}|GIR 0AA)$'
  ) not valid,
  add constraint locations_phone_uk_e164 check (phone is null or phone ~ '^\+44[0-9]{9,10}$') not valid;

alter table public.practices
  drop column category,
  drop column address_line1,
  drop column address_line2,
  drop column city,
  drop column postcode,
  drop column phone,
  drop column email,
  drop column website,
  drop column opening_hours;

-- ---------------------------------------------------------------------------
-- 5. Membership. Organisation owners come from the old 'owner' rows.
-- ---------------------------------------------------------------------------
insert into public.organisation_members (organisation_id, user_id, role)
select p.organisation_id, m.user_id, 'organisation_owner'
from public.practice_members m join public.practices p on p.id = m.practice_id
where m.role = 'owner';

delete from public.practice_members where role = 'owner';
alter table public.practice_members drop constraint salon_members_role_check;
update public.practice_members set role = 'practice_manager' where role = 'admin';
update public.practice_members set role = 'receptionist' where role = 'staff';

alter table public.practice_members
  alter column role drop default,
  add column all_locations boolean not null default true,
  add column status text not null default 'active' check (status in ('active', 'suspended')),
  add constraint practice_members_role_fk foreign key (role) references public.roles (key),
  add constraint practice_members_role_check check (role in ('practice_manager', 'dentist', 'receptionist', 'admin_staff')),
  -- A manager administers the whole practice, so the role cannot be location-restricted.
  add constraint practice_members_manager_all_locations check (role <> 'practice_manager' or all_locations),
  add constraint practice_members_practice_id_id_key unique (practice_id, id);

create table public.practice_member_locations (
  practice_id uuid not null,
  member_id uuid not null,
  location_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (member_id, location_id),
  foreign key (practice_id, member_id) references public.practice_members (practice_id, id) on delete cascade,
  foreign key (practice_id, location_id) references public.locations (practice_id, id) on delete cascade
);
create index practice_member_locations_location_idx on public.practice_member_locations (location_id);

-- ---------------------------------------------------------------------------
-- 6. Tenant-scoped foreign keys. In addition to the existing single-column keys, a child
--    row must belong to the same practice as the row it references.
-- ---------------------------------------------------------------------------
alter table public.customers add constraint customers_practice_id_id_key unique (practice_id, id);
alter table public.conversations add constraint conversations_practice_id_id_key unique (practice_id, id);

alter table public.conversations
  add constraint conversations_customer_same_practice
  foreign key (practice_id, customer_id) references public.customers (practice_id, id) on delete cascade;
alter table public.messages
  add constraint messages_conversation_same_practice
  foreign key (practice_id, conversation_id) references public.conversations (practice_id, id) on delete cascade;
alter table public.handoffs
  add constraint handoffs_conversation_same_practice
  foreign key (practice_id, conversation_id) references public.conversations (practice_id, id) on delete cascade;
alter table public.appointment_requests
  add constraint appointment_requests_customer_same_practice
  foreign key (practice_id, customer_id) references public.customers (practice_id, id) on delete cascade;

-- ---------------------------------------------------------------------------
-- 7. Handover reasons for a dental setting.
-- ---------------------------------------------------------------------------
alter table public.handoffs drop constraint handoffs_reason_check;
update public.handoffs set reason = 'clinical_concern' where reason = 'allergy_or_reaction';
alter table public.handoffs add constraint handoffs_reason_check check (reason in (
  'human_request', 'complaint', 'refund', 'clinical_concern', 'urgent_clinical',
  'low_confidence', 'change_or_cancel', 'other'));

-- ---------------------------------------------------------------------------
-- 8. Drop the old policies and helper functions, then rebuild on the new model.
-- ---------------------------------------------------------------------------
drop policy users_select on public.users;
drop policy salons_select on public.practices;
drop policy salons_update on public.practices;
drop policy salon_members_select on public.practice_members;
drop policy salon_members_insert on public.practice_members;
drop policy salon_members_update on public.practice_members;
drop policy salon_members_delete on public.practice_members;
drop policy salon_settings_select on public.practice_settings;
drop policy salon_settings_update on public.practice_settings;
drop policy whatsapp_accounts_select on public.whatsapp_accounts;
drop policy customers_select on public.customers;
drop policy messages_select on public.messages;
drop policy conversations_select on public.conversations;
drop policy conversations_update on public.conversations;
drop policy services_select on public.services;
drop policy services_insert on public.services;
drop policy services_update on public.services;
drop policy services_delete on public.services;
drop policy faqs_select on public.faqs;
drop policy faqs_insert on public.faqs;
drop policy faqs_update on public.faqs;
drop policy faqs_delete on public.faqs;
drop policy appointment_requests_select on public.appointment_requests;
drop policy appointment_requests_update on public.appointment_requests;
drop policy handoffs_select on public.handoffs;
drop policy handoffs_update on public.handoffs;
drop policy knowledge_entries_select on public.knowledge_entries;
drop policy knowledge_entries_insert on public.knowledge_entries;
drop policy knowledge_entries_update on public.knowledge_entries;
drop policy knowledge_entries_delete on public.knowledge_entries;

drop function public.is_salon_member(uuid);
drop function public.has_salon_role(uuid, text[]);
drop function public.shares_salon_with(uuid);

-- ---------------------------------------------------------------------------
-- 9. Membership helpers. SECURITY DEFINER so policies can consult the membership tables
--    without recursing into their own RLS. Identity always comes from auth.uid().
-- ---------------------------------------------------------------------------

-- Organisation owners reach every practice in their organisation; other staff reach the
-- practices they have an active membership of.
create or replace function public.is_practice_member(p_practice_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.practice_members m
    where m.practice_id = p_practice_id and m.user_id = auth.uid() and m.status = 'active'
  ) or exists (
    select 1 from public.practices p
    join public.organisation_members om on om.organisation_id = p.organisation_id
    where p.id = p_practice_id and om.user_id = auth.uid()
  );
$$;

create or replace function public.has_practice_permission(p_practice_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.practice_members m
    join public.role_permissions rp on rp.role = m.role
    where m.practice_id = p_practice_id and m.user_id = auth.uid() and m.status = 'active'
      and rp.permission = p_permission
  ) or exists (
    select 1 from public.practices p
    join public.organisation_members om on om.organisation_id = p.organisation_id
    join public.role_permissions rp on rp.role = om.role
    where p.id = p_practice_id and om.user_id = auth.uid() and rp.permission = p_permission
  );
$$;

create or replace function public.is_organisation_member(p_organisation_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organisation_members om
    where om.organisation_id = p_organisation_id and om.user_id = auth.uid()
  ) or exists (
    select 1 from public.practice_members m
    join public.practices p on p.id = m.practice_id
    where p.organisation_id = p_organisation_id and m.user_id = auth.uid() and m.status = 'active'
  );
$$;

create or replace function public.has_organisation_permission(p_organisation_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organisation_members om
    join public.role_permissions rp on rp.role = om.role
    where om.organisation_id = p_organisation_id and om.user_id = auth.uid() and rp.permission = p_permission
  );
$$;

-- Location-level access: organisation owners and all-locations members reach every location of
-- their practice; restricted members reach only the locations listed for them. Practice-wide
-- data (practices, locations list) is visible to every member; location-scoped patient data added
-- in later phases is filtered with this function.
create or replace function public.can_access_location(p_location_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.locations l
    where l.id = p_location_id and (
      exists (
        select 1 from public.practices p
        join public.organisation_members om on om.organisation_id = p.organisation_id
        where p.id = l.practice_id and om.user_id = auth.uid()
      )
      or exists (
        select 1 from public.practice_members m
        where m.practice_id = l.practice_id and m.user_id = auth.uid() and m.status = 'active'
          and (m.all_locations or exists (
            select 1 from public.practice_member_locations pl
            where pl.member_id = m.id and pl.location_id = l.id))
      )
    )
  );
$$;

-- True when the current user and p_user_id both have access to at least one common practice.
create or replace function public.shares_practice_with(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.practices p
    where public.is_practice_member(p.id) and (
      exists (select 1 from public.practice_members t
              where t.practice_id = p.id and t.user_id = p_user_id and t.status = 'active')
      or exists (select 1 from public.organisation_members o
                 where o.organisation_id = p.organisation_id and o.user_id = p_user_id)
    )
  );
$$;

-- Keeps membership roles and permissions honest: a role may only be assigned in its own scope.
-- (Enforced by CHECK constraints above; helper functions here are read-only.)

-- ---------------------------------------------------------------------------
-- 10. RLS: enable on new tables, then policies for everything
-- ---------------------------------------------------------------------------
alter table public.roles enable row level security;
alter table public.permissions enable row level security;
alter table public.role_permissions enable row level security;
alter table public.organisations enable row level security;
alter table public.organisation_members enable row level security;
alter table public.locations enable row level security;
alter table public.practice_member_locations enable row level security;

-- Reference data: readable by any signed-in user, writable by nobody (migrations only).
create policy roles_select on public.roles for select to authenticated using (true);
create policy permissions_select on public.permissions for select to authenticated using (true);
create policy role_permissions_select on public.role_permissions for select to authenticated using (true);

create policy users_select on public.users for select to authenticated
  using (id = auth.uid() or public.shares_practice_with(id));

-- organisations are created through create_organisation_with_practice(), never by direct insert.
create policy organisations_select on public.organisations for select to authenticated
  using (public.is_organisation_member(id));
create policy organisations_update on public.organisations for update to authenticated
  using (public.has_organisation_permission(id, 'organisation.manage'))
  with check (public.has_organisation_permission(id, 'organisation.manage'));

create policy organisation_members_select on public.organisation_members for select to authenticated
  using (public.is_organisation_member(organisation_id));

-- practices are created through RPCs. Name is knowledge (published via publish_knowledge()).
create policy practices_select on public.practices for select to authenticated
  using (public.is_practice_member(id));
create policy practices_update on public.practices for update to authenticated
  using (public.has_practice_permission(id, 'practice.manage'))
  with check (public.has_practice_permission(id, 'practice.manage'));

-- locations: every member sees the practice's locations. Staff create and edit NON-primary
-- locations directly; the primary location (what the AI tells patients) changes only through
-- publish_knowledge(), and cannot be edited or deleted here.
create policy locations_select on public.locations for select to authenticated
  using (public.is_practice_member(practice_id));
create policy locations_insert on public.locations for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'locations.manage') and not is_primary);
create policy locations_update on public.locations for update to authenticated
  using (public.has_practice_permission(practice_id, 'locations.manage') and not is_primary)
  with check (public.has_practice_permission(practice_id, 'locations.manage') and not is_primary);
create policy locations_delete on public.locations for delete to authenticated
  using (public.has_practice_permission(practice_id, 'locations.manage') and not is_primary);

-- practice_members: everyone in the practice sees the team. Members are added through
-- add_practice_member(); managers may change or remove OTHER members, never themselves
-- (no self-escalation, no self-lockout).
create policy practice_members_select on public.practice_members for select to authenticated
  using (public.is_practice_member(practice_id));
create policy practice_members_update on public.practice_members for update to authenticated
  using (public.has_practice_permission(practice_id, 'members.manage') and user_id <> auth.uid())
  with check (public.has_practice_permission(practice_id, 'members.manage') and user_id <> auth.uid());
create policy practice_members_delete on public.practice_members for delete to authenticated
  using (public.has_practice_permission(practice_id, 'members.manage') and user_id <> auth.uid());

create policy practice_member_locations_select on public.practice_member_locations for select to authenticated
  using (public.is_practice_member(practice_id));
create policy practice_member_locations_insert on public.practice_member_locations for insert to authenticated
  with check (
    public.has_practice_permission(practice_id, 'members.manage')
    and not exists (select 1 from public.practice_members m where m.id = member_id and m.user_id = auth.uid())
  );
create policy practice_member_locations_delete on public.practice_member_locations for delete to authenticated
  using (
    public.has_practice_permission(practice_id, 'members.manage')
    and not exists (select 1 from public.practice_members m where m.id = member_id and m.user_id = auth.uid())
  );

create policy practice_settings_select on public.practice_settings for select to authenticated
  using (public.is_practice_member(practice_id));
create policy practice_settings_update on public.practice_settings for update to authenticated
  using (public.has_practice_permission(practice_id, 'practice.manage'))
  with check (public.has_practice_permission(practice_id, 'practice.manage'));

create policy whatsapp_accounts_select on public.whatsapp_accounts for select to authenticated
  using (public.is_practice_member(practice_id));

create policy customers_select on public.customers for select to authenticated
  using (public.has_practice_permission(practice_id, 'patients.view'));
create policy messages_select on public.messages for select to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.view'));
create policy conversations_select on public.conversations for select to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.view'));
create policy conversations_update on public.conversations for update to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.manage'))
  with check (public.has_practice_permission(practice_id, 'conversations.manage'));

create policy services_select on public.services for select to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.view'));
create policy services_insert on public.services for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'knowledge.edit'));
create policy services_update on public.services for update to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.edit'))
  with check (public.has_practice_permission(practice_id, 'knowledge.edit'));
create policy services_delete on public.services for delete to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.edit'));

create policy faqs_select on public.faqs for select to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.view'));
create policy faqs_insert on public.faqs for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'knowledge.edit'));
create policy faqs_update on public.faqs for update to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.edit'))
  with check (public.has_practice_permission(practice_id, 'knowledge.edit'));
create policy faqs_delete on public.faqs for delete to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.edit'));

create policy knowledge_entries_select on public.knowledge_entries for select to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.view'));
create policy knowledge_entries_insert on public.knowledge_entries for insert to authenticated
  with check (public.has_practice_permission(practice_id, 'knowledge.edit'));
create policy knowledge_entries_update on public.knowledge_entries for update to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.edit'))
  with check (public.has_practice_permission(practice_id, 'knowledge.edit'));
create policy knowledge_entries_delete on public.knowledge_entries for delete to authenticated
  using (public.has_practice_permission(practice_id, 'knowledge.edit'));

create policy appointment_requests_select on public.appointment_requests for select to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.view'));
create policy appointment_requests_update on public.appointment_requests for update to authenticated
  using (public.has_practice_permission(practice_id, 'appointments.manage'))
  with check (public.has_practice_permission(practice_id, 'appointments.manage'));

create policy handoffs_select on public.handoffs for select to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.view'));
create policy handoffs_update on public.handoffs for update to authenticated
  using (public.has_practice_permission(practice_id, 'conversations.manage'))
  with check (public.has_practice_permission(practice_id, 'conversations.manage'));

-- ---------------------------------------------------------------------------
-- 11. Grants (defence in depth beneath RLS). New tables start closed.
-- ---------------------------------------------------------------------------
revoke all on public.roles, public.permissions, public.role_permissions,
  public.organisations, public.organisation_members, public.locations,
  public.practice_member_locations from anon, authenticated;

grant select on public.roles, public.permissions, public.role_permissions,
  public.organisations, public.organisation_members, public.locations,
  public.practice_member_locations to authenticated;

grant update (name) on public.organisations to authenticated;

-- Non-primary locations only (see policies). is_primary and practice_id are never updatable.
grant insert (practice_id, name, is_active, address_line1, address_line2, city, postcode, phone, email, website, opening_hours)
  on public.locations to authenticated;
grant update (name, is_active, address_line1, address_line2, city, postcode, phone, email, website, opening_hours)
  on public.locations to authenticated;
grant delete on public.locations to authenticated;

grant insert (practice_id, member_id, location_id), delete on public.practice_member_locations to authenticated;

-- practice_members: rows are added by add_practice_member(); users may only change role, location
-- scope and status of OTHER members, or remove them.
revoke insert, update, delete on public.practice_members from authenticated;
grant update (role, all_locations, status), delete on public.practice_members to authenticated;

grant execute on function public.is_practice_member(uuid) to authenticated;
grant execute on function public.has_practice_permission(uuid, text) to authenticated;
grant execute on function public.is_organisation_member(uuid) to authenticated;
grant execute on function public.has_organisation_permission(uuid, text) to authenticated;
grant execute on function public.can_access_location(uuid) to authenticated;
grant execute on function public.shares_practice_with(uuid) to authenticated;
revoke execute on function public.is_practice_member(uuid) from public, anon;
revoke execute on function public.has_practice_permission(uuid, text) from public, anon;
revoke execute on function public.is_organisation_member(uuid) from public, anon;
revoke execute on function public.has_organisation_permission(uuid, text) from public, anon;
revoke execute on function public.can_access_location(uuid) from public, anon;
revoke execute on function public.shares_practice_with(uuid) from public, anon;
