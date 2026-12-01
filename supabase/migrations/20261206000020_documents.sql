-- Phase 7a: the documents hub.
--
-- Files live in a PRIVATE storage bucket. The browser never holds a storage key: the server issues
-- short-lived signed URLs for one upload or one download at a time, and every download is audited.
-- This table holds the metadata and is the only thing row-level security has to protect.
--
-- Clinical documents (radiographs, clinical photographs, treatment plans, medical histories, referrals)
-- are visible only to people with documents.clinical (dentists and owners). Everyone with documents.view
-- sees administrative documents. The category decides: `is_clinical` is server-derived, never user-set.
--
-- Deleting a document is a soft delete: the metadata tombstone stays for the audit trail and the file
-- itself is queued for removal from storage (storage_deletions), so nothing is silently kept.

-- ---------------------------------------------------------------------------
-- 1. Which categories are clinical
-- ---------------------------------------------------------------------------
create or replace function public.is_clinical_category(p_category text)
returns boolean language sql immutable set search_path = public as $$
  select p_category in ('radiograph', 'clinical_photo', 'treatment_plan', 'medical_history', 'referral', 'clinical_other')
$$;

-- ---------------------------------------------------------------------------
-- 2. Documents
-- ---------------------------------------------------------------------------
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices (id) on delete cascade,
  patient_id uuid,                                   -- null: a practice document (policy, price list, rota)
  category text not null check (category in (
    'radiograph', 'clinical_photo', 'treatment_plan', 'medical_history', 'referral', 'clinical_other',
    'consent_form', 'identification', 'invoice', 'insurance', 'correspondence', 'practice_document', 'other')),
  is_clinical boolean not null default false,        -- server-derived from the category
  title text not null check (char_length(btrim(title)) between 1 and 200),
  file_name text not null check (char_length(btrim(file_name)) between 1 and 255),
  mime_type text not null check (char_length(mime_type) between 3 and 120),
  size_bytes integer check (size_bytes is null or size_bytes between 1 and 26214400),   -- 25 MB
  storage_path text not null unique check (char_length(storage_path) between 3 and 400),
  status text not null default 'pending' check (status in ('pending', 'ready')),
  source text not null default 'upload' check (source in ('upload', 'email_attachment', 'generated')),
  uploaded_by uuid references public.users (id) on delete set null,
  deleted_at timestamptz,
  deleted_by uuid references public.users (id) on delete set null,
  delete_reason text check (delete_reason is null or char_length(delete_reason) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (practice_id, patient_id) references public.patients (practice_id, id) on delete cascade,
  constraint documents_ready_has_size check (status <> 'ready' or size_bytes is not null),
  constraint documents_practice_doc_category check (patient_id is not null or category = 'practice_document')
);
create index documents_patient_idx on public.documents (practice_id, patient_id, created_at desc) where deleted_at is null;
create index documents_practice_idx on public.documents (practice_id, category, created_at desc) where deleted_at is null;
create index documents_pending_idx on public.documents (created_at) where status = 'pending';
create trigger documents_updated_at before update on public.documents
  for each row execute function public.set_updated_at();
create trigger documents_audit after insert or update or delete on public.documents
  for each row execute function public.audit_row_change('document');

-- ---------------------------------------------------------------------------
-- 3. Files waiting to be removed from the bucket (filled by triggers, emptied by the purge cron)
-- ---------------------------------------------------------------------------
create table public.storage_deletions (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid,
  storage_path text not null,
  reason text not null check (reason in ('deleted', 'erased', 'abandoned')),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);
create index storage_deletions_queue_idx on public.storage_deletions (created_at) where attempts < 5;

-- A file whose row disappears (staff erasure, a patient erased, a practice deleted) must leave the bucket too.
create or replace function public.documents_after_delete()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.storage_deletions (practice_id, storage_path, reason)
  values (old.practice_id, old.storage_path, 'erased');
  return old;
end $$;
create trigger documents_after_delete after delete on public.documents
  for each row execute function public.documents_after_delete();

-- ---------------------------------------------------------------------------
-- 4. The category decides `is_clinical`; a few fields are server-owned
-- ---------------------------------------------------------------------------
create or replace function public.documents_before_write()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.is_clinical := public.is_clinical_category(new.category);
  if tg_op = 'INSERT' then
    new.uploaded_by := coalesce(auth.uid(), new.uploaded_by);
    new.deleted_at := null; new.deleted_by := null; new.delete_reason := null;
    if new.patient_id is not null and not exists (
      select 1 from public.patients p where p.id = new.patient_id and p.practice_id = new.practice_id) then
      raise exception 'that patient does not belong to this practice' using errcode = '23503';
    end if;
  else
    if new.practice_id is distinct from old.practice_id
       or new.patient_id is distinct from old.patient_id
       or new.storage_path is distinct from old.storage_path
       or new.source is distinct from old.source then
      raise exception 'that field cannot be changed' using errcode = '42501';
    end if;
    if auth.uid() is not null and new.category is distinct from old.category
       and public.is_clinical_category(new.category) and not public.has_practice_permission(new.practice_id, 'documents.clinical') then
      raise exception 'you cannot make a document clinical' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
create trigger documents_before_write before insert or update on public.documents
  for each row execute function public.documents_before_write();

-- ---------------------------------------------------------------------------
-- 5. RLS
-- ---------------------------------------------------------------------------
alter table public.documents enable row level security;
alter table public.storage_deletions enable row level security;   -- no policy: service role only

create policy documents_select on public.documents for select to authenticated
  using (
    deleted_at is null
    and public.has_practice_permission(practice_id, 'documents.view')
    and (not is_clinical or public.has_practice_permission(practice_id, 'documents.clinical'))
  );
create policy documents_insert on public.documents for insert to authenticated
  with check (
    public.has_practice_permission(practice_id, 'documents.upload')
    and (not public.is_clinical_category(category) or public.has_practice_permission(practice_id, 'documents.clinical'))
  );
-- Only the metadata of a document you can already see, and only while it is not deleted.
create policy documents_update on public.documents for update to authenticated
  using (
    deleted_at is null
    and public.has_practice_permission(practice_id, 'documents.upload')
    and (not is_clinical or public.has_practice_permission(practice_id, 'documents.clinical'))
  )
  with check (
    public.has_practice_permission(practice_id, 'documents.upload')
    and (not public.is_clinical_category(category) or public.has_practice_permission(practice_id, 'documents.clinical'))
  );
-- No delete policy: a document is soft-deleted through delete_document().

-- Supabase grants new tables to the API roles by default, so every table is taken away first
-- and only the intended columns are given back.
revoke all on public.documents, public.storage_deletions from anon, authenticated;
grant select on public.documents to authenticated;
grant insert (practice_id, patient_id, category, title, file_name, mime_type, size_bytes, storage_path, status, source)
  on public.documents to authenticated;
grant update (title, category, status, size_bytes) on public.documents to authenticated;
revoke all on public.storage_deletions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Deleting: the metadata stays as a tombstone, the file is queued for removal
-- ---------------------------------------------------------------------------
create or replace function public.delete_document(p_document_id uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_document_id;
  if d.id is null or d.deleted_at is not null then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  if not public.has_practice_permission(d.practice_id, 'documents.upload')
     or (d.is_clinical and not public.has_practice_permission(d.practice_id, 'documents.clinical'))
     or (d.uploaded_by is distinct from auth.uid() and not public.has_practice_permission(d.practice_id, 'practice.manage')) then
    raise exception 'you cannot delete this document' using errcode = '42501';
  end if;

  update public.documents
     set deleted_at = now(), deleted_by = auth.uid(), delete_reason = nullif(btrim(p_reason), '')
   where id = d.id;
  insert into public.storage_deletions (practice_id, storage_path, reason) values (d.practice_id, d.storage_path, 'deleted');
  return jsonb_build_object('deleted', true, 'document_id', d.id);
end $$;

-- Upload links that were never used: the row and the file both go after a day.
create or replace function public.abandon_stale_uploads()
returns integer language plpgsql security definer set search_path = public as $$
declare v_count integer;
begin
  with gone as (
    delete from public.documents
     where status = 'pending' and created_at < now() - interval '1 day'
    returning 1
  ) select count(*) into v_count from gone;      -- the delete trigger queues each file for removal
  return v_count;
end $$;

-- A person opening a file is recorded: who, which document, when. The file itself is never copied.
create or replace function public.log_document_access(p_document_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  select * into d from public.documents where id = p_document_id and deleted_at is null;
  if d.id is null
     or not public.has_practice_permission(d.practice_id, 'documents.view')
     or (d.is_clinical and not public.has_practice_permission(d.practice_id, 'documents.clinical')) then
    raise exception 'document not found' using errcode = 'P0002';
  end if;
  insert into public.audit_logs (practice_id, actor_user_id, actor_type, action, entity_type, entity_id, metadata)
  values (d.practice_id, auth.uid(), public.audit_actor_type(), 'document.download', 'document', d.id,
          jsonb_build_object('patient_id', d.patient_id, 'category', d.category, 'is_clinical', d.is_clinical));
end $$;

revoke execute on function public.documents_before_write() from public, anon, authenticated;
revoke execute on function public.documents_after_delete() from public, anon, authenticated;
revoke execute on function public.abandon_stale_uploads() from public, anon, authenticated;
revoke execute on function public.is_clinical_category(text) from public, anon;
revoke execute on function public.delete_document(uuid, text) from public, anon;
revoke execute on function public.log_document_access(uuid) from public, anon;
grant execute on function public.is_clinical_category(text) to authenticated;
grant execute on function public.delete_document(uuid, text) to authenticated;
grant execute on function public.log_document_access(uuid) to authenticated;
