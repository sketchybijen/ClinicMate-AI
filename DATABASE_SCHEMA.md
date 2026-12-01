# Database Schema

Source of truth: `supabase/migrations/`. Apply with `npx supabase db push` (linked project) or `npx supabase db reset` (local). Never edit tables in the dashboard. Migrations are forward-only; existing ones are never edited.

| Migration | Contents |
|---|---|
| `…0001_core_tables` | Original tables, indexes, `updated_at` triggers, sign-up profile trigger |
| `…0002_rls_and_grants` | Original RLS and grants (superseded for access control by migration 10) |
| `…0003_functions` | `claim_jobs`, `search_faqs`, `dashboard_summary`, `purge_expired_data` (recreated in 11) |
| `…0004_uk_address_and_phone` | Structured UK address, postcode and +44 phone checks |
| `…0005_whatsapp_messaging` | `ingest_inbound_message`, `record_message_status`, `queue_outbound_message` |
| `…0006_embedded_signup` | `registration_pin_encrypted`, `connected_via` (not granted to browser sessions) |
| `…0007`, `…0008` | `apply_ai_decision`; message arrival time ordering |
| `…0009_knowledge_centre` | Draft/published knowledge, `knowledge_entries`, `publish_knowledge`, `search_knowledge` |
| **`20261130000010_dental_tenancy`** | Organisations, locations, roles/permissions, salon→practice rename and backfill, new RLS, composite FKs |
| **`20261130000011_dental_functions`** | All functions recreated under practice naming; onboarding, `create_practice`, `add_practice_member` |
| **`20261201000012_patients_crm`** | `customers → patients`; patient contacts, preferences, external ids; consent ledger; leads and activities; follow-up tasks; audit log; match reviews; permission `patients.delete`; drops the single-column FKs that duplicated the composite ones (PostgREST ambiguity) |
| **`20261202000014_knowledge_v2`** | `knowledge_categories`, `knowledge_items` (scoped, versioned), `knowledge_versions`, `knowledge_publications`; FAQs, custom entries and policy columns migrated into items and dropped; `services` and `locations` gain drafts, scope, dates, AI visibility, history; permission `knowledge.clinical_review` |
| **`20261203000016_inbox`** | Conversation channel, subject, assignee, location; email message ids and statuses; `conversation_notes`, `message_templates`, `email_accounts`, `message_suggestions`; permission `templates.manage` |
| **`20261208000022_integrations`** | `integrations` (encrypted credentials, server-owned status); `import_runs.kind` gains `pms_patients`; `set_integration_credentials`, `record_integration_sync` |
| **`20261207000021_imports`** | `import_runs`, `import_rows`; permission `patients.import`; `start_import_run`, `claim_import_rows`, `record_import_row`, `finish_import_run`, `log_export` |
| **`20261206000020_documents`** | `documents`, `storage_deletions`; clinical gating; `delete_document`, `log_document_access`, `abandon_stale_uploads` |
| **`20261205000019_appointments`** | `practitioners`, `appointments`, `appointment_reminders`; double-booking guard; reminder engine (`run_reminders`, `prepare_reminder`, `queue_reminder_message`) |
| **`20261204000018_automations`** | `automation_rules`; `messages.purpose`; task kinds `new_lead`, `awaiting_patient`; `run_automations`, `can_contact`, `queue_marketing_message` |
| **`20261203000017_inbox_functions`** | `ingest_inbound_email`, `record_email_status`, `assign_conversation`, `resolve_message_suggestion`; `ingest_inbound_message` (one conversation per patient per channel); `apply_ai_decision` v3 (`p_as_suggestion`) |
| **`20261202000015_knowledge_v2_functions`** | `ai_knowledge_items`, `ai_services`, `search_knowledge`, `publish_knowledge`, `discard_knowledge_drafts`, `publish_shared_knowledge`, `discard_shared_knowledge_drafts`, `review_knowledge_item`, `restore_knowledge_version` |
| **`20261201000013_crm_functions`** | Contact normalisation, audit and consent triggers, `upsert_patient_from_payload`, `resolve_patient_match_review`, `record_consent`, `consent_status`, `search_patients`, `patient_timeline`, `export_patient_data`, `erase_patient`; `ingest_inbound_message` / `apply_ai_decision` / `purge_expired_data` updated |

Migrations 1–9 were written for the salon-era product. Migration 10 renames `salons → practices`, `salon_members → practice_members`, `salon_settings → practice_settings` and every `salon_id → practice_id`, creates one organisation (same id as the practice) and one primary location per existing practice, maps roles (`owner → organisation_owner`, `admin → practice_manager`, `staff → receptionist`) and renames the handover reason `allergy_or_reaction → clinical_concern`. `tests/db/migration-backfill.test.ts` builds a salon-era database, migrates it and checks nothing is lost.

## Tenancy and access tables

| Table | Purpose | Notable constraints |
|---|---|---|
| `organisations` | The group / legal owner | name 1–120 chars |
| `organisation_members` | Organisation owners | role = `organisation_owner`; unique (organisation, user) |
| `practices` | A dental practice (name, timezone, currency) | `organisation_id` not null |
| `locations` | A site: structured UK address, phone (+44), email, website, opening hours | exactly one `is_primary` per practice (unique partial index); name unique per practice (case-insensitive); postcode and phone format checks; unique `(practice_id, id)` for composite FKs |
| `practice_members` | Practice staff | role in practice_manager/dentist/receptionist/admin_staff; `status` active/suspended; `all_locations`; a practice manager must have `all_locations`; unique (practice, user) |
| `practice_member_locations` | Location restriction for a member | composite FKs to `practice_members(practice_id,id)` and `locations(practice_id,id)`: a restriction can only name this practice's locations |
| `roles`, `permissions`, `role_permissions` | The permission matrix (reference data, read-only to users) | mirrored by `src/lib/auth/permissions.ts` |
| `users` | Profile row per `auth.users` account | |
| `practice_settings` | AI on/off, notification emails, retention days, knowledge version, a pending practice name (`draft`) | 1:1 with practice |

## Data tables (practice-scoped)

All carry `practice_id` with `ON DELETE CASCADE`.

| Table | Purpose | Notes |
|---|---|---|
| `whatsapp_accounts` | Connected WhatsApp number | unique practice, unique `phone_number_id`; token encrypted |
| `patients` | A person known to the practice (enquiry, active, inactive, archived). Structured name, date of birth, `source` (whatsapp, manual, csv_import, pms_sync), fast stop flag `opted_out` | `wa_id` optional (unique per practice when set); unique (practice, id); must have some identity; DOB ≥ 1900 |
| `conversations` | One thread per patient | composite FK to patients |
| `messages` | Inbound/outbound with delivery status and AI metadata | composite FK to conversations; unique wamid; one AI reply per inbound |
| `services`, `knowledge_items` | Knowledge (see below) | full-text search vectors |
| `appointment_requests` | Collected request (always starts `PENDING`) | composite FK to patients; **a request is not a booking** |
| `handoffs` | Human-handover cases | reason in human_request, complaint, refund, clinical_concern, urgent_clinical, low_confidence, change_or_cancel, other; one open per conversation |
| `webhook_events`, `jobs` | Dedupe log; background queue | service role only |

## Permissions

`organisation_owner`: all. `practice_manager`: all except `organisation.manage`. Others:

| Permission | dentist | receptionist | admin staff |
|---|:-:|:-:|:-:|
| knowledge.view | ✓ | ✓ | ✓ |
| conversations.view | ✓ | ✓ | ✓ |
| conversations.reply / manage | | ✓ | |
| patients.view / edit | ✓ | ✓ | ✓ |
| appointments.view | ✓ | ✓ | ✓ |
| appointments.manage | | ✓ | |
| documents.view / upload | ✓ | ✓ | ✓ |
| documents.clinical | ✓ | | |
| knowledge.edit / publish, practice.manage, members.manage, locations.manage, automations.manage, integrations.manage, **patients.export, patients.delete, audit.view** | | | |

Permissions still "reserved" (`documents.*`, `automations.manage`, `integrations.manage`) exist so the matrix is designed once; they are enforced when their module ships. `patients.export`, `patients.delete` and `audit.view` are enforced from Phase 2.

## Row Level Security summary

Policies call `is_practice_member(practice_id)` or `has_practice_permission(practice_id, permission)`. Both treat an **active** `practice_members` row or organisation ownership as access; suspended members have none.

| Table | Read | Write |
|---|---|---|
| organisations | members of the organisation | `organisation.manage`: name only |
| organisation_members | members of the organisation | nobody (RPC only) |
| practices | `is_practice_member` | `practice.manage`: timezone, currency (name is knowledge → publish) |
| locations | `is_practice_member` | `locations.manage`: create (name + draft), rename, activate/deactivate, write `draft`; **address, phone, email, website and hours change only through `publish_knowledge()`, for every location** |
| practice_members | `is_practice_member` | `members.manage`, **never your own row**; only role/location scope/status; insert only via `add_practice_member()` |
| practice_member_locations | `is_practice_member` | `members.manage`, never your own |
| practice_settings | `is_practice_member` | `practice.manage` |
| patients | `patients.view` | `patients.edit`: first/last/preferred name, date of birth, status only. Creation through `upsert_patient_from_payload`; `wa_id`, `source`, `opted_out` never user-writable |
| conversations / messages / handoffs | `conversations.view` | conversations & handoffs status: `conversations.manage` |
| knowledge_items, services | practice scope: `knowledge.view`; organisation-shared items: any member of the organisation | practice scope: `knowledge.edit`; shared: `organisation.manage`. Insert (always a draft), write `draft`, switch `ai_visible`, archive. **Live columns, `status = published` and the clinical-review columns are never user-writable.** Delete only never-published drafts |
| knowledge_versions, knowledge_publications | as above | nobody (written by the publish functions; append-only) |
| appointment_requests | `appointments.view` | status only: `appointments.manage` |
| whatsapp_accounts | `is_practice_member`, status columns only | server only |
| webhook_events, jobs | nobody | service role |
| anon | nothing on any table or function | |

## Functions

Signed-in users: `create_organisation_with_practice` (first onboarding; refused if the user already belongs anywhere), `create_practice` (organisation owner adds a practice with its primary location), `add_practice_member(practice, email, role, location_ids)` (existing accounts only; `members.manage`), `publish_knowledge(practice, note)` (`knowledge.publish`), `discard_knowledge_drafts` (`knowledge.edit`), `publish_shared_knowledge` / `discard_shared_knowledge_drafts` (organisation owners), `review_knowledge_item` (`knowledge.clinical_review`), `restore_knowledge_version` (restores into the draft), `ai_knowledge_items`, `ai_services`, `search_knowledge`, `dashboard_summary`, and the read-only helpers `is_practice_member`, `has_practice_permission`, `is_organisation_member`, `has_organisation_permission`, `can_access_location`, `shares_practice_with`.

Service role only: `ingest_inbound_message`, `record_message_status`, `queue_outbound_message`, `apply_ai_decision`, `claim_jobs`, `purge_expired_data`. Each does its whole job in one transaction and checks that the conversation belongs to the practice it is given.

## Patient CRM tables (Phase 2)

All practice-scoped with composite `(practice_id, patient_id)` foreign keys (cascade on patient deletion), except `audit_logs`.

| Table | Purpose | Notable rules |
|---|---|---|
| `patient_contacts` | Mobile, phone, email | `normalised_value` set by trigger (digits with country code / lower-case email); unique per (patient, kind, value); one primary per kind; users' rows always `source = manual`; the WhatsApp number is mirrored here (`source = whatsapp`) |
| `patient_preferences` | Channel, language, preferred location, administrative contact notes | 1:1; **no clinical information** |
| `patient_external_ids` | PMS identifier per system, source of truth, sync status, last sync, last error | unique (practice, system, id) and (patient, system); users cannot write |
| `consent_records` | **Append-only consent ledger** (purpose × channel, granted/withdrawn, source, evidence, who, when) | a grant needs a patient-evidence source *and* written evidence; there is no import/sync source, so imported data can never grant; update is blocked for everyone; `all_messages` withdrawal sets `patients.opted_out` |
| `leads`, `lead_activities` | Enquiries and their notes/calls/status changes | new WhatsApp patients get a lead; assignee must have practice access; activities are append-only |
| `follow_up_tasks` | Staff work queue | `dedupe_key` makes automated creation idempotent; completion records who/when; handovers and appointment requests create tasks |
| `audit_logs` | Who did what, to which record, when | **no foreign keys**, no values stored (field names and ids only), immutable (update/delete/truncate blocked even for the service role), readable with `audit.view` |
| `patient_match_reviews` | Uncertain matches between an incoming record and existing patients | written by the server; resolved through `resolve_patient_match_review`; the incoming record is cleared on resolution |

Row-level audit triggers cover patients, contacts, preferences, external ids, consent, memberships and review resolution; `record_audit_event` records reads (`patient.view`) and exports; `apply_ai_decision` marks its writes as actor `ai`.

Decisions: patients are **practice-wide** (location restriction applies to location-scoped data such as appointments and documents); merging two existing patients is **not implemented** (it would mean re-pointing an append-only ledger); review resolution links an *incoming record* to an existing patient (blank fields only) or creates a new patient.

## Knowledge Centre v2 (Phase 3)

| Table | Purpose | Notable rules |
|---|---|---|
| `knowledge_categories` | 12 reference categories: practice information, opening hours and locations, treatments, services, pricing, clinicians, FAQs, policies, aftercare, preparation, payment options, promotions | each is `answer` or `quote_only` (treatments, aftercare and preparation are quote-only) |
| `knowledge_items` | One table for all text knowledge. Scope: **organisation-shared** (`practice_id` null), **practice**, or **location** override | status draft / published / archived; `draft` jsonb for pending edits; effective and expiry dates; `ai_visible`; `slot` for single-value items (one live per slot and scope; a narrower scope with the same slot overrides); `overrides_item_id` (narrower scope, same category, same organisation, own practice; checked by trigger); created-by / updated-by; `version_no`; clinical-review columns |
| `services` | Structured treatments/services and prices | same controls as items: draft, archive, dates, `ai_visible`, optional `location_id` and `overrides_service_id` (location prices) |
| `locations` | gain `draft`, `version_no`, `published_at` | address/phone/hours published like any knowledge |
| `knowledge_versions` | A snapshot of the content at every publish (item, service, location) | append-only; restore copies a snapshot into the **draft**, never live |
| `knowledge_publications` | A log of publishes: version, note, counts, who, when | |

**What the assistant may use** is decided in one place (`ai_knowledge_items`, `ai_services`): published, not archived, `ai_visible`, inside its dates, quote-only wording only once a clinician has reviewed it, applicable to the location, and not overridden by a narrower item. `src/lib/knowledge/resolve.ts` is its TypeScript twin (used to explain "why is the assistant not using this?" and to preview drafts); a test keeps them identical. **Clinical wording** (aftercare, preparation, treatment descriptions) is quoted exactly and never extended; editing it withdraws the review until a clinician (dentist or organisation owner) confirms the new wording.

Migration 14 moved FAQs, custom entries and the policy columns into items (policies become slot items such as `cancellation_policy`; parking directions become a location-scoped item), kept pending edits as drafts, started version history at 1 for everything live, and dropped `faqs`, `knowledge_entries` and the old columns. `tests/db/migration-backfill.test.ts` checks it against a salon-era database.

## Planned tables (not created yet; each arrives with the workflow that needs it)

Phase 4: `email_accounts`, `message_templates`. Phase 5: `automation_rules`, `campaigns`, `campaign_enrolments`. Phase 6: `appointment_types`, `resources`, `staff_members`, `availability`, `appointments`, `waiting_list`. Phase 7: `document_categories`, `patient_documents`, `document_access_logs`, `retention_policies`, `integrations`, `external_record_mappings`, `sync_jobs`. See BUILD_PLAN.md.

## Unified inbox (Phase 4)

| Table / change | Purpose | Notable rules |
|---|---|---|
| `conversations` | gain `channel` (whatsapp, email), `subject`, `assigned_to`/`assigned_at`, `location_id` | **one conversation per patient per channel**; assignment only through `assign_conversation()` (assignee must work in the practice; audited) |
| `messages` | gain `email_message_id`; statuses add `bounced`, `complained` | unique (practice, email_message_id) |
| `patient_contacts` | gain `invalid_at`, `invalid_reason` | a bounced address is marked invalid; set by the server only |
| `conversation_notes` | Internal staff notes | append-only; read with `conversations.view`, written with `conversations.reply` |
| `message_templates` | Reusable replies (administrative or marketing) | write: `templates.manage` (managers, owners); WhatsApp approval status is not user-writable; **marketing cannot be sent until Phase 5** |
| `email_accounts` | The practice's sending identity and inbound routing token | one per practice; `domain_status`, `status`, `inbound_token`, `last_error` are server-owned; changing the sender address resets verification; no secrets stored |
| `message_suggestions` | A drafted reply for a person to approve | written by the server; one per inbound message; **email is never auto-replied** |

Inbound email: `ingest_inbound_email` is duplicate-safe (event id and Message-ID), practice-scoped, attaches to a patient only when exactly one has that address (a shared address creates a new enquiry), and clears an "invalid" mark when the patient writes in. `record_email_status`: delivery moves forward only; a **bounce** marks the address invalid; a **spam complaint** withdraws email consent (marketing, reminders, recall, service messages), which blocks all further email to that patient, and raises a high-priority task.

## Automations and consent-gated contact (Phase 5)

| Object | Purpose | Notable rules |
|---|---|---|
| `automation_rules` | Per-practice setting for each of three rules (`unanswered_enquiry` 4h, `new_lead_no_contact` 24h, `awaiting_patient_chase` 72h by default; no row = default) | read: any member; write: `automations.manage`; assignee must work in the practice; audited |
| `run_automations(practice?)` | Creates follow-up **tasks** only, never messages | service role only; idempotent through task dedupe keys (a completed task is not recreated for the same trigger; a new unanswered message makes a new one); ignores opted-out patients, closed conversations and anything older than 14/30/60 days so a first run does not flood staff; skips an assignee who has left |
| `can_contact(patient, channel, purpose)` | One answer used by every sender: `{allowed, reason}` | `service` and `reminders`: allowed unless withdrawn; `recall` and `marketing`: need a recorded grant for that channel; opted-out, withdrawn and bounced/no-address are refused |
| `queue_marketing_message(...)` | Checks `can_contact` and queues in one transaction, appends "Reply STOP", sets `messages.purpose = 'marketing'` | service role only |
| `messages.purpose` | `service` or `marketing` | records which kind of message each one was |

Suppression is the consent ledger plus `patients.opted_out` plus `patient_contacts.invalid_at` (bounces); there is no separate list.

## Appointments and reminders (Phase 6)

| Table | Purpose | Notable rules |
|---|---|---|
| `practitioners` | A diary (dentist, hygienist, ...), optionally linked to a user | read: `appointments.view`; write: `practice.manage`; never deleted, only deactivated |
| `appointments` | The practice's own appointment book | tenant-scoped composite FKs to patient, location, practitioner; read/write need `appointments.view` / `appointments.manage` **and** access to the location; **no delete** (cancel instead); end after start and at most 8 hours; the patient and practice can never change; notes are administrative only (500 chars, no clinical detail) |
| double-booking | A practitioner cannot have two scheduled/confirmed appointments that overlap | trigger with a per-practitioner advisory lock (refused with SQLSTATE 23P01); cancelled/completed/no-show free the slot; an inactive practitioner cannot be booked |
| `appointment_reminders` | One reminder per appointment start time | server-owned (read-only to members); due 06:00 UK time the day before; moving an appointment skips the old one and plans a new one; cancelling skips it; created too close to the start is skipped as `too_late` |
| requests | Booking from an `appointment_requests` row marks it CONFIRMED | the request must belong to the same patient and practice |
| tasks | Cancelling or marking no-show raises exactly one `cancellation_follow_up` task | dedupe key |

Reminder engine (service role only): `run_reminders()` puts one job per due reminder on the queue; the job calls `prepare_reminder()` (chooses a channel through `can_contact(..., 'reminders')`: email with a verified practice address, else WhatsApp only inside the 24-hour window, else skips and raises a "phone the patient" task) and `queue_reminder_message()` (idempotent; the message is sent by the normal delivery job with sender type `system`).

## Documents (Phase 7a)

Files live in a **private** Supabase Storage bucket (`patient-documents`). The database holds only metadata, so row-level security has one thing to protect; the browser never holds a storage key.

| Table / object | Purpose | Notable rules |
|---|---|---|
| `documents` | One row per file: category, title, file name, type, size, storage path, uploader | `is_clinical` is derived from the category by a trigger and can never be set by a user; the practice, patient, storage path and source can never change; a row with no patient must be a `practice_document`; a `ready` row must have a size; 25 MB limit; storage paths are unique |
| clinical gating | Radiographs, clinical photographs, treatment plans, medical histories, referrals and other clinical documents | visible and uploadable only with `documents.clinical` (dentists, managers, owners); everyone with `documents.view` sees administrative documents; recategorising something as clinical also needs the permission |
| `delete_document()` | Soft delete | keeps a tombstone (who, when, why) for the audit trail, hides the row, and queues the file for removal; you may delete your own uploads, `practice.manage` may delete anyone's; clinical documents need `documents.clinical` |
| `storage_deletions` | Files waiting to leave the bucket | service role only (no policy, no grants); filled by the delete function and by an AFTER DELETE trigger, so erasing a patient or a practice also removes their files; emptied by the daily purge, five attempts then left alone |
| `log_document_access()` | Records every file opened: who, which document, when | refuses (and so blocks the link) unless the person may see that document; the file and its name are never copied into the log |
| `abandon_stale_uploads()` | Upload links nobody used | pending rows older than a day are deleted, which queues their files |

Uploads are two steps and the file never passes through the application server: `POST /api/documents/upload-url` writes the row through the user's own session (so RLS decides) and returns one signed URL valid for two minutes; the browser PUTs the file; `POST /api/documents/[id]/confirm` asks storage what actually arrived and records the **stored** size before the document becomes visible.

## CSV imports and exports (Phase 7b)

An import is a staged, resumable job rather than one long request, so a large file cannot be half-applied by a timeout.

| Object | Purpose | Notable rules |
|---|---|---|
| `patients.import` | New permission | owners and practice managers only: an import writes many records at once |
| `import_runs` | One row per import: file name, mapping, counts, errors | readable with `patients.import`; written only by the server (no insert/update policy); `errors` holds row **numbers** and reasons, never values, capped at 100 |
| `import_rows` | The staged rows while the run lasts | **no policy and no grants**: staged personal data is never readable by a user; each row's payload is emptied as it is recorded and all rows are deleted when the run ends |
| `start_import_run()` | Stages rows and queues one `import_patients` job | refuses an empty file and more than 20,000 rows |
| `claim_import_rows()` / `record_import_row()` | A batch at a time, counted once | recording a row twice cannot double-count; the first outcome stands |
| `finish_import_run()` | Ends the run and deletes the staged rows | records a run-level failure as row 0 |
| `log_export()` | Records who exported the patient list and how many rows | needs `patients.export`; the exported data is never copied into the log |

Each row goes through the same duplicate-safe intake engine staff use, in batch mode: a certain match is **linked** (blanks filled, nothing overwritten), an uncertain one waits in the **review queue**, only a clear non-match **creates** a patient. Imported details are `source = 'csv_import'`, which the consent ledger can never treat as a grant.

## Integrations (Phase 7c)

| Object | Purpose | Notable rules |
|---|---|---|
| `integrations` | One row per practice per external system | members see status and settings; `integrations.manage` changes them; **credentials are encrypted (AES-256-GCM) and the column is granted to nobody**, so no signed-in user can read them |
| server-owned fields | `status`, `credentials_encrypted`, `last_sync_at`, `last_sync_run_id`, `last_error` | not granted for update: an attempt is refused, not quietly ignored. Changing the settings disconnects the integration until the credentials are entered again |
| sync | Records are staged as an `import_runs` row with `kind = 'pms_patients'` | the same duplicate-safe intake as a CSV import: link, create, or send to the review queue; synced details are `source = 'pms_sync'`, which is never consent |

Every table added in Phases 5–7 now begins with `revoke all ... from anon, authenticated`, because Supabase's default privileges grant new tables to the API roles; only the intended columns are granted back.
