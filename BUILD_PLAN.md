# ClinicMate AI — Build Plan (dental practice operating platform)

Product direction changed from beauty salons to **UK independent private dental practices and small private groups (about 1–10 locations)**. This plan replaces the salon-era plan (still available in git history). The product is a central *operating* platform (patient relationships, communications, appointment coordination, practice knowledge, follow-up automation, patient documents). It is **not** a clinical record system.

Last updated: 2026-11-30 (Phase 1 in progress; see "Status" at the bottom).

---

## 1. Existing implementation summary (inspected before any change)

A working single-tenant "salon" product: one Next.js 16 app (App Router, TypeScript strict, Tailwind 4, shadcn/ui, Lucide) + one Supabase project. 9 migrations, 28 test files, **591 tests passing, typecheck and lint clean at baseline**.

| Area | What exists | State |
|---|---|---|
| Auth | Supabase Auth (email+password, reset, callback), `proxy.ts` session refresh, `requireSalonContext()` derives the salon from `salon_members` | Working. One salon per user |
| Tenancy | `salons` → `salon_members(owner/admin/staff)`; every table carries `salon_id`; RLS via `is_salon_member` / `has_salon_role`; column-level grants | Working, flat (no organisation, no locations, 3 roles) |
| WhatsApp | Webhook (HMAC verify, dedupe, 1 MB cap), atomic ingest RPC, delivery with retries, 24 h window, opt-out, Embedded Signup, encrypted tokens, mock + live modes | Built, tested against a faked Meta only |
| Job queue | `jobs` table, `claim_jobs` (`SKIP LOCKED`, retries, dead-letter), `after()` + cron safety net | Working |
| AI receptionist | Versioned prompt, deterministic safety layer (pre-model handover, post-model reply validation), Zod-validated JSON, `apply_ai_decision` transaction, mock + OpenAI providers, simulator | Working; **content is salon-specific** |
| Knowledge Centre | Services, FAQs, entries, business details, policies; draft → publish (atomic), AI reads published only, full-text retrieval, "Test your AI" | Working; flat, no categories/versions/scopes |
| Conversations | `customers`, `conversations`, `messages`, `handoffs`, `appointment_requests` (PENDING → staff confirm) | Backend only; **no inbox UI** |
| Tests | PGlite runs the real migrations: RLS/grant tests, API route tests, pipeline tests | Strong foundation |

Not present: patient CRM, consent ledger, audit log, inbox/staff screens, email channel, follow-up automation, calendar, document storage, integration hub, CSV import/export, location model, permissions model.

## 2. Components that can be reused unchanged (or with renames only)

- Supabase client trio, `proxy.ts`, API envelope/errors/rate-limit helpers, crypto (AES-256-GCM).
- The whole WhatsApp layer (signature, parse, ingest, status, window, delivery, client) and the job queue/worker/cron.
- The AI pipeline *structure* (provider factory, mock/OpenAI providers, Zod contract, retrieval, `apply_ai_decision` pattern) — it already matches the brief's "AI never touches the DB or sends" rule.
- Draft/publish mechanism and the forced-draft trigger pattern.
- shadcn UI kit, knowledge editor components, simulator, PGlite test harness, UK phone/postcode validation.
- Idempotency patterns (unique event ids, one-AI-reply-per-inbound, dedupe keys).

## 3. Salon-specific items requiring change

| Item | Change |
|---|---|
| `salons`, `salon_members`, `salon_settings`, every `salon_id` column and `p_salon_id` RPC parameter | Rename to `practices`, `practice_members`, `practice_settings`, `practice_id` |
| `salons.category` (nails/lashes/hair/beauty) | Dropped |
| Address / phone / email / website / opening hours on `salons` | Move to `locations` (single source of truth; first location is `is_primary`) |
| Roles `owner/admin/staff` | Organisation owner, practice manager, dentist, receptionist, administrative staff, backed by a permission matrix |
| "one salon per user" rule | Users may belong to several practices/locations |
| Receptionist prompt v1/v2 (beauty salon, patch tests, nail vocabulary) | New dental prompt; v1/v2 removed |
| Safety rules/replies ("salon team", allergy/reaction) | Dental wording; clinical-concern and urgent-clinical handovers; signposting wording |
| Retrieval synonyms, mock provider, sample data (nails/lashes services) | Dental vocabulary and **synthetic** dental sample data |
| `handoffs.reason = allergy_or_reaction` | `clinical_concern`, `urgent_clinical` |
| Onboarding form/route (`/api/onboarding/salon`) | Organisation + practice + first location |
| Docs, `.env.example` wording, tests | Updated |
| `customers` table | Renamed to `patients` in **Phase 2** (avoids renaming twice) |

## 4. Proposed dental product architecture

Modular monolith (unchanged principle): one Next.js app, one Postgres, modules as folders under `src/lib/<module>` with their routes and screens, sharing auth, RLS, the job queue and the messaging layer. No microservices.

```
Organisation (the group; billing/legal owner)
 └─ Practice (a dental practice: its own patients, WhatsApp number, knowledge, automations)
     └─ Location (a physical site; address, hours, phone). >= 1 per practice
```

- **Tenant isolation root:** every patient-/communication-owning table carries `practice_id`; `practices.organisation_id` ties practices to the group. RLS checks membership via helper functions; intra-tenant foreign keys are composite `(practice_id, id)` so a row can never point at another practice's row.
- **Access:** `organisation_members` (organisation owner: all practices in the group) and `practice_members` (one role per practice, optionally restricted to specific locations). Permissions are data (`roles`, `permissions`, `role_permissions`) mirrored by a typed TS matrix with a test that keeps the two identical.
- **Server-side checks:** `requirePracticeContext({ permission })` derives organisation, practice, role and location access from the signed-in user's memberships; a client-supplied practice id (or the active-practice cookie) is only ever a *preference* that is validated against RLS-visible memberships.
- **Source of truth:** ClinicMate owns communications, enquiries/leads, follow-ups, knowledge and automation config; an existing PMS owns clinical notes, authoritative imaging and (initially) the diary. Documented in ARCHITECTURE.md and INTEGRATIONS.md.

## 5. Database migration plan (forward-only, tested in PGlite)

Existing migrations 1–9 are never edited (a Supabase project may already have them applied).

| Migration | Phase | Content |
|---|---|---|
| 10 `dental_tenancy` | 1 | Organisations, locations, permissions; rename salon → practice; backfill; helper functions; new RLS and grants; composite FKs |
| 11 `dental_functions` | 1 | Recreate every function under practice naming; onboarding RPC; member management RPCs; publish writes primary location |
| 12 `patients_crm` | 2 | `patients` (renamed from `customers`), `patient_contacts`, `patient_preferences`, `patient_external_ids`, `consent_records`, `leads`, `lead_activities`, `follow_up_tasks`, `audit_logs`, match-review queue |
| 13 `knowledge_v2` | 3 | `knowledge_categories`, `knowledge_items` (scope organisation/practice/location, versions, effective/expiry, AI visibility), migrate FAQs/entries; services/treatments/pricing |
| 14 `inbox_email` | 4 | `email_accounts`, `message_templates`, assignment, staff notes, email messages |
| 15 `automations` | 5 | `automation_rules`, `campaigns`, `campaign_enrolments`, suppression checks, idempotency keys |
| 16 `appointments` | 6 | `appointment_types`, `resources`, `staff_members`, `availability`, `appointments`, `waiting_list` |
| 17 `documents_integrations` | 7 | `document_categories`, `patient_documents`, `document_access_logs`, `retention_policies`, `integrations`, `external_record_mappings`, `sync_jobs` |

Tables from the brief that are **deliberately not created yet**: each is introduced in the phase that has a workflow needing it. `webhook_events`, `job_queue` (existing `jobs`), `whatsapp_accounts`, `conversations`, `messages`, `users` already exist.

## 6. Security gaps found in the existing code (and disposition)

| # | Gap | Severity | Disposition |
|---|---|---|---|
| 1 | No audit log anywhere | High before live data | Phase 2 (`audit_logs`), written by every later module |
| 2 | No consent records; `opted_out` boolean only | High before messaging beyond replies | Phase 2 |
| 3 | Intra-tenant FKs are single-column (a message could reference another tenant's conversation if application code erred) | Medium | **Phase 1** (composite FKs) |
| 4 | Flat 3-role model; any member can pause/resume AI, update requests | Medium | **Phase 1** (permission-based RLS) |
| 5 | Retention only deletes stale conversations by age | Medium | Phase 7 (`retention_policies`, deletion workflow) |
| 6 | Rate limiter is in-memory per instance | Low | Documented in SECURITY.md; revisit at pilot scale |
| 7 | `whatsapp_accounts` / message bodies stored unencrypted at rest beyond Supabase's disk encryption | Accepted | Documented: relies on provider encryption; application-level encryption only for tokens |
| 8 | No DPIA, supplier register or backup/restore procedure | Blocker for live patient data | Documented in DATA_PROTECTION.md / SECURITY.md; must be completed before pilot |
| 9 | AI replies and logs could include patient text in application logs | **Closed (Phase 8)** | Reviewed: the mock WhatsApp sender logged the number and message text, and two webhook handlers logged whole error objects. Both now log a length, a masked number and an error message only |

No *critical* issue blocks Phase 1.

## 7. Ordered implementation tasks

**Phase 1 — Foundation (this phase)**
1. Baseline checks (done: tsc/lint clean, 591 tests).
2. Migration 10/11: organisations, practices, locations, roles/permissions, membership, RLS, backfill.
3. `src/lib/auth` permission matrix + `requirePracticeContext`; active-practice selection.
4. Rename all code, routes, RPC calls, tests to practice terminology.
5. Onboarding: organisation + practice + first location; practice switcher.
6. Dental AI content: prompt v3, safety rules/replies, retrieval vocabulary, synthetic sample data.
7. Tenancy/permission/RLS tests (isolation across organisations, role matrix, location access, escalation attempts).
8. Documentation (ARCHITECTURE, DATABASE_SCHEMA, SECURITY, DATA_PROTECTION, ENVIRONMENT_VARIABLES, TESTING, README, API_DOCUMENTATION, INTEGRATIONS stub).

**Phases 2–8** follow the brief's order (Patient CRM → Knowledge Centre v2 → Inbox/Email → Automations → Appointments → Documents/CSV/Integrations → E2E, security review, pilot checklist). Each phase ends with typecheck, lint, tests, migration and RLS review, documentation and an "incomplete functionality" list; no phase starts with an open critical issue.

## Status

### Phase 1 — complete (2026-11-30), with the gaps below

Checks at the end of the phase: `tsc` clean, `eslint` clean, **760 tests passing in 32 files** (baseline was 591 in 28), `next build` succeeds, all 11 migrations apply on PGlite, and a salon-era database migrates without data loss (`tests/db/migration-backfill.test.ts`). The new tenancy suite fails when RLS rules are weakened (mutation-checked).

Delivered: organisation → practice → location model; five roles with a database-backed, test-synchronised permission matrix; permission-based RLS and column grants; tenant-scoped composite FKs; `create_organisation_with_practice`, `create_practice`, `add_practice_member`; server-side `requirePracticeContext({ permission })` with validated active-practice selection; onboarding and practice switcher; all salon terminology removed (schema, code, tests, docs); dental receptionist prompt v3, urgent/clinical handovers, dental retrieval vocabulary and synthetic sample data; full documentation set.

**Review notes (RLS):** every table has RLS; `anon` has no table or function access (tested for every table); service-only functions are not executable by signed-in users (tested); managers cannot edit their own membership or location scope; the primary location is only changed by `publish_knowledge()`.

**Known incomplete / deliberately deferred (none is a critical security or integrity issue for synthetic-data development):**
- No team-management screen, invitation email, or UI/routes to add locations and practices (DB functions, RLS and tests exist). Members can only be added if they already have an account.
- `practice_settings` update policy requires `practice.manage`, which is also what draft edits of business details need; `knowledge.edit` and `practice.manage` are held by the same roles today. Revisit if they diverge (Phase 3 moves drafts to `knowledge_items`).
- Business details edit the **primary** location only until Knowledge Centre v2.
- `customers` → `patients` rename and location-scoped patient data: Phase 2.
- Urgent/clinical wording and keyword rules are a draft and **need clinical-lead review**; they are keyword-based, not triage.
- Audit log, consent ledger, DPIA, supplier DPAs, backup-restore drill, MFA: required before live patient data (SECURITY.md, DATA_PROTECTION.md).
- Real Meta and real OpenAI paths never exercised. No browser/E2E UI tests yet.

### Phase 2 — Patient CRM: complete (2026-12-01), with the gaps below

Checks at the end of the phase: `tsc` clean, `eslint` clean, **946 tests passing in 37 files**, `next build` succeeds, 13 migrations apply on PGlite. Guards mutation-checked (consent grant constraint, "exactly one candidate" WhatsApp link rule).

Delivered: `customers → patients`; contacts, preferences, external ids; **append-only consent ledger** (grants need patient evidence and written evidence; imports can never grant; STOP honoured); **immutable audit log** (changes by trigger, reads/exports by `record_audit_event`, no values stored); leads and activities; follow-up tasks (handovers and appointment requests create them, idempotently); duplicate-safe matching (pure engine, interactive confirmation, batch link/queue/create, review queue and resolution); duplicate-safe WhatsApp ingestion (attach to the one patient who has the number, never guess); patient search, activity timeline; subject-access export and erasure; ~30 API routes; screens for patients (list, new, profile), reviews, tasks, audit log; sidebar by permission.

Also fixed: duplicate single-column foreign keys from Phase 1 would have made PostgREST reject embedded selects as ambiguous (dropped in migration 12; **not verifiable locally**); retention no longer deletes staff-created, imported or consented patients.

**Known incomplete / deferred:**
- Merging two existing patients (needs a design for re-pointing the append-only ledger).
- No CSV import/export screens (engine and review queue exist; Phase 7), no inbox or send from a profile (Phase 4), no UI for the preferred location, no STOP confirmation message.
- The screens have never been run in a browser, and PostgREST embeds, `on delete set null (column)` on Supabase's Postgres version and RLS under real JWTs are untested outside PGlite: verify on a development Supabase project before relying on them.
- Task list sorts priority after paging (not stable across pages).
- Audit log has no retention policy or review routine yet (before pilot).
- Clinical-lead review of the assistant's urgent/clinical wording still outstanding (Phase 1 item).

### Phase 3 — Knowledge Centre v2: complete (2026-12-02), with the gaps below

Checks: `tsc` clean, `eslint` clean, **1,108 tests passing in 42 files**, `next build` succeeds, 15 migrations apply on PGlite. Mutation-checked: clinical-review gating and the status guard.

Delivered: one scoped, versioned `knowledge_items` store (organisation-shared, practice, location overrides; explicit or slot-based overrides); 12 categories; draft / published / archived; effective and expiry dates; AI-visibility switch; created-by / updated-by; version snapshot on every publish with restore-as-draft; publish and discard for a practice and for organisation-shared content (owners); services and locations drafted and published the same way (every location, not just the primary); FAQs, entries and policies migrated; **clinical wording (aftercare, preparation, treatments) is quote-only and used only after a clinician review** (`knowledge.clinical_review`: dentists and organisation owners; editing withdraws the review); the assistant reads only `ai_knowledge_items` / `ai_services`; TypeScript twin (`resolve.ts`) agrees with SQL (tested); Knowledge Centre screens (per category, scope, history, assistant-use explanations) and "Test your AI" with location, used and not-used lists; ~25 API routes.

**Known incomplete / deferred:**
- Screens never run in a browser; supabase-js calls to the new functions (including the `.or(...)` filter in preview mode) and PostgREST embeds are unverified outside PGlite.
- The assistant answers for the practice's primary location until conversations carry a location (Phase 4).
- No bulk import of knowledge; no side-by-side version diff (history shows versions and restores as draft).
- Clinical review applies after publish (the wording is live to staff but unused by the assistant until reviewed).
- Urgent/clinical wording still needs clinician sign-off; the prompt rule for quote-only wording is a draft.

### Phase 4 — Unified inbox, email, assignment: complete (2026-11-30), with the gaps below

Migrations 16–17; email provider/webhook layer; inbox, assignment, notes, templates and email-settings API and screens. tsc, eslint, `next build` clean; 1,183 tests pass.

Known incomplete:
- Email (Resend) is tested only against fakes; the webhook payload and signature shapes follow the docs and are unverified against the real service.
- Screens have never been run in a browser; supabase-js calls and PostgREST embeds are unverified against a real project.
- Email attachments are ignored (Phase 7). WhatsApp templates / out-of-window sending are not built. Marketing templates cannot be sent until Phase 5.
- The assistant answers for the primary location unless the conversation has a location. No confirmation reply on STOP.
- Handover reasons are shown as prettified codes and may read awkwardly.

### Phase 5 — Follow-up automations, consent and suppression: complete (2026-11-30), with the gaps below

Migration 18; rules engine (tasks only), `can_contact`, consent-gated marketing sends, rule settings API and screen.

Known incomplete:
- Rules run once a day (Vercel Hobby cron limit) and on "Check now"; hourly needs a paid plan or an external pinger.
- Recall (due-date based) automation waits for appointments (Phase 6). Automations never send messages by design; there are no bulk campaigns, only 1:1 marketing replies from the inbox.
- WhatsApp marketing outside the 24-hour window needs approved templates (not built). Email marketing has a "Reply STOP" line but no one-click unsubscribe link or header.
- No quiet-hours rule. Task escalation (raising priority of overdue tasks) is not built.
- Screens have never been run in a browser.

### Phase 6 — Appointments, calendar, reminders: complete (2026-12-01), with the gaps below

Migration 19; appointment book with double-booking protection, practitioners, booking requests, day-before reminders through the job queue, calendar screens.

Known incomplete:
- This is the practice's own diary; it does not sync with a practice-management system (Phase 7 adapters).
- Reminders run once a day (06:00 UK time target, cron at 07:00 UTC) and only the day-before reminder exists; no confirmation reply ("reply Y"), no second reminder, no SMS.
- WhatsApp reminders only inside the 24-hour window (approved templates not built); otherwise staff get a phone task.
- No opening-hours or leave/blocked-time checks when booking; no recurring appointments; no waiting list; the assistant never books or quotes availability.
- Recall (due-date) automation still needs a "last visit" signal and is not built.
- Screens have never been run in a browser.

### Phase 7a — Documents hub: complete (2026-12-01), with the gaps below

Migration 20; private-bucket storage with signed URLs, clinical gating, audited downloads, deletion that removes the file, documents screens and a card on the patient profile.

Known incomplete:
- Never exercised against a real Supabase Storage bucket: `STORAGE_MODE=mock` by default, and the bucket must be created (and kept private) by hand.
- No virus scanning and no parsing of file contents; only PDF, JPEG, PNG, WebP, TIFF, HEIC and plain text up to 25 MB are accepted (no DICOM, no Office formats).
- No preview in the browser (files open through a one-minute signed link), no version history, no bulk upload, no attachments from email (Phase 4 ignores them).
- Uploading from the documents page files a practice document; patient documents are uploaded from the patient's profile. The patient card has no rename.
- Screens have never been run in a browser.

### Phase 7b — CSV import and export: complete (2026-12-01), with the gaps below

Migration 21; CSV reader, column mapping, preview, staged resumable import through the duplicate-safe intake engine, patient CSV export, import wizard and export control.

Known incomplete:
- At most 20,000 rows and 5 MB per file; the file is sent as text in one request rather than uploaded to storage.
- Patients only: no import of appointments, treatments or documents.
- Dates are read as ISO, UK order or written months; anything else is reported by row number rather than guessed.
- No undo for an import (rows that matched go to the review queue, so nothing is silently merged, but a created patient must be removed by hand).
- Screens have never been run in a browser.

### Phase 7c — Integration adapters: complete (2026-12-01), with the gaps below

Migration 22; adapter contract, encrypted credentials, read-only patient sync reusing the import machinery, daily sync cron, connection screen.

Known incomplete:
- **No real practice-management vendor is implemented**: only a mock system with synthetic records.
- Patients only (no appointments), read-only (never writes back), and the sync is a full or "since last sync" pull with no paging or conflict reporting beyond the review queue.
- `last_sync_at` advances even when the external system returns nothing, so an adapter without a reliable "changed since" filter would re-send everything.
- Screens have never been run in a browser.

### Phase 8 — End-to-end tests, security review, documentation, pilot checklist: complete (2026-12-01)

- `tests/e2e/patient-journey.test.ts`: one patient across every module, from the first email to erasure.
- `tests/db/security-invariants.test.ts`: whole-schema checks, so a table added later cannot miss row-level security, grants or `search_path`.
- `tests/api/route-guards.test.ts`: every route on disk refuses an anonymous caller.
- Security review written up in `SECURITY.md`, with one high-severity finding found and fixed (default privileges on new tables had left integration credentials readable).
- `PILOT_CHECKLIST.md`: what must be true before a real practice uses this, including everything that has never been run against a real service.

Known incomplete:
- **No browser tests and no screen has ever been opened.** The end-to-end suite goes through the database and the real functions, not the user interface. This is the largest remaining gap.
- Nothing has run against real Meta, OpenAI, Resend or Supabase Storage.
- No load or concurrency testing beyond the job-claim tests; the double-booking advisory lock cannot be exercised by the test database.
- No dependency vulnerability scanning in the build, and no reporting or analytics screens.

### The build is feature-complete for a pilot, subject to `PILOT_CHECKLIST.md`.

### Reference: the original phase 4 notes (old Phase 4 text below is kept for reference)
Conversations list and thread screens, staff replies and notes, assignment, message templates, email provider (Resend), delivery status, escalation.
