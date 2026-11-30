# ClinicMate AI — Architecture

ClinicMate AI is a **dental practice operating platform** for UK independent private practices and small private groups (about 1–10 locations). It connects patient relationships, communications, appointment coordination, practice knowledge, follow-up automation and patient documents. It is **not** a clinical record system and does not replace a practice management system (PMS) or radiology software.

One Next.js application on Vercel, one Supabase project. A **modular monolith**: no microservices, no separate workers, no Redis, no vector database.

```
Patient ──WhatsApp──> Meta Cloud API ──webhook──> POST /api/webhooks/whatsapp
                                                     │ verify signature, dedupe,
                                                     │ store message, insert job, 200 OK
                                                     ▼
                                          jobs table ──after()/cron──> worker
                                                                         │
                      ┌──────────────────────────────────────────────────┤
                      ▼                                                  ▼
             lib/ai (OpenAI, JSON output)                    lib/whatsapp (send, 24h window)
                      │ validated by app code only
                      ▼
              apply_ai_decision (one transaction) ──> Supabase Postgres (RLS)
                                                          ▲
Practice staff ──browser──> Next.js dashboard + /api/* ───┘ (user session, RLS enforced)
```

## Tenancy model

```
Organisation   the group / legal owner (billing, organisation owners)
 └─ Practice   a dental practice: its own patients, WhatsApp number, knowledge, automations
     └─ Location   a physical site: address, phone, opening hours. At least one per practice
```

- **Isolation root.** Every table that holds practice data carries `practice_id`; `practices.organisation_id` ties a practice to its group. A practice never sees another practice's data, **even inside the same organisation**, unless the user is an organisation owner.
- **Tenant-scoped foreign keys.** Child rows reference their parent with `(practice_id, id)` composite keys (`messages → conversations → customers`, `handoffs`, `appointment_requests`, `practice_member_locations → locations`), so a row can never point at another practice's row even if application code is wrong.
- **Memberships.** `organisation_members` (organisation owner: every practice in the group) and `practice_members` (one role per practice; optionally restricted to listed locations via `practice_member_locations`). A user may belong to several practices; the dashboard remembers which one they are working in.
- **Roles and permissions.** Five roles (organisation owner, practice manager, dentist, receptionist, administrative staff) map to permissions such as `knowledge.publish` or `conversations.reply`. The matrix is **data** (`roles`, `permissions`, `role_permissions`), enforced by RLS through `has_practice_permission()`, and mirrored in `src/lib/auth/permissions.ts` for route handlers and UI. A test fails if the two ever differ.
- **Location access.** `can_access_location()` is ready for location-scoped data. Practice-wide data (the practice itself, its list of locations) is visible to every member; location-scoped patient data arriving in later phases is filtered with this function.

## Trust boundaries

1. **Browser → API.** Authenticated by Supabase session cookie. `requirePracticeContext({ permission })` derives organisation, practice, role and location access from the user's memberships under RLS. **Clients never send a trusted `organisation_id` or `practice_id`.** The active-practice cookie (`cm_practice`) is only a *preference*, used if (and only if) that practice is one the database says the user can reach.
2. **Meta → webhook.** No cookie. Authenticated by `X-Hub-Signature-256` HMAC. Uses the service-role client, always with a practice id resolved from `phone_number_id`.
3. **AI → application.** The model only returns JSON. It cannot reach the database or WhatsApp. Application code validates (Zod), applies deterministic safety rules that can override the model, and only then executes actions.
4. **Cron → API.** `Authorization: Bearer $CRON_SECRET`.

## Source of truth

| ClinicMate owns (initially) | An existing PMS owns (initially) |
|---|---|
| Communication history | Clinical notes |
| Enquiry and lead workflows | Authoritative radiographs and clinical imaging |
| Follow-up tasks | Existing clinical record history |
| Practice knowledge | Appointment records where the PMS controls the diary |
| Automation configuration | |

Where patient contact data is synchronised, its source and last sync time are recorded; newer local or external data is never silently overwritten (Phase 2 and 7). Appointment availability is never claimed by ClinicMate unless it has been verified and an authorised booking action succeeded. See INTEGRATIONS.md.

## Code layout

```
src/app/            Routes: (auth) pages, onboarding, dashboard, api/*
src/proxy.ts        Session refresh + optimistic redirects (Next 16 "proxy", formerly middleware)
src/lib/auth/       Roles, permissions (pure, shared with UI)
src/lib/api/        Practice context (auth.ts), errors, response envelope, rate limit
src/lib/practice/   Primary-location helpers
src/lib/supabase/   server (cookie session), client (browser), admin (service role, server-only)
src/lib/validation/ Zod schemas shared by routes and forms
src/lib/security/   AES-256-GCM secret encryption
src/lib/database/   Query modules used by pages and routes
src/lib/whatsapp/   Client, webhook parsing, signature, delivery, 24h window
src/lib/ai/         Prompt, retrieval, safety rules, providers (mock/openai)
src/lib/knowledge/  Knowledge Centre state, validation, draft/publish mapping
src/lib/jobs/       Job runner
src/components/     ui (shadcn), dashboard, settings, knowledge, simulator
supabase/migrations Versioned SQL; the only way schema changes
tests/              db (RLS via PGlite), unit, api, integration
```

Rule: route handlers and React components stay thin; business logic lives in `src/lib/*` so it can be tested without HTTP.

## The receptionist assistant

For each inbound message the job worker runs: gate (paused, AI off, opted out, already answered) → deterministic handover rules (the model is skipped for clinical and urgent topics) → model call through a provider (`mock` or `openai`, `AI_MODE`) → Zod validation → reply validation → appointment-field validation → one transaction (`apply_ai_decision`) that queues the reply, saves collected fields, opens a handover and pauses the AI, or creates a `PENDING` appointment request → a `send_message` job delivers it (`WHATSAPP_MODE`). The model only influences what is said; code decides what happens. Pipeline: retrieve **published** knowledge → permitted conversation context → structured output → validate → business rules and permissions → suggest or execute → record and audit.

Safety rules enforced in code, whatever the model says: no diagnosis, no treatment recommendations, no clinical advice, no invented prices/hours/availability, no booking claims; clinical concerns, urgent clinical symptoms, complaints and requests for a human are handed to staff. See AI_PROMPTS.md.

## Patient CRM (Phase 2)

`patients` is the practice's list of people (enquiries, active, inactive, archived) with contacts, administrative preferences, PMS identifiers, a consent ledger, enquiries (leads), follow-up tasks and an activity timeline. Everything is practice-scoped and permission-checked in the database (`patients.view` / `patients.edit`; export and erasure need `patients.export` / `patients.delete`).

- **No duplicates.** `src/lib/patients/matching.ts` (pure, tested) scores an incoming record against existing patients: a PMS record number or two independent kinds of evidence are *certain*; a shared phone or email, or a similar name, is *uncertain* and goes to a person; a conflicting date of birth blocks "certain". Staff typing a patient are shown possible duplicates before anything is written; imports and syncs link certain matches (blanks filled, **nothing overwritten**, conflicts reported), queue uncertain ones in `patient_match_reviews`, and create the rest. Inbound WhatsApp attaches a number to an existing patient only when exactly one patient has it as a phone contact.
- **Consent.** `consent_records` is append-only; a grant needs patient-evidence and written evidence; imported or synchronised data can never grant. A patient sending STOP, or staff recording a withdrawal, sets the stop flag every sender checks.
- **Audit.** Row triggers record who changed what (field names, never values); reads and exports are recorded through `record_audit_event`; the log is immutable.
- **Work queue.** Handovers and appointment requests from the assistant become follow-up tasks (idempotent through `dedupe_key`); new WhatsApp patients get an enquiry.
- **Not built:** merging two existing patients (it would mean re-pointing an append-only ledger); see DATABASE_SCHEMA.md.

## Knowledge Centre and publishing

One scoped, versioned store (`knowledge_items` plus structured `services` and `locations`). Content can be **shared by the whole organisation**, belong to a **practice**, or **override** it for one **location**. Every edit is a **draft** (held in a `draft` column), so what patients are told never changes mid-edit; **Publish** (`knowledge.publish`; organisation owners for shared content) validates and promotes everything in one transaction and writes a **version snapshot** per changed record, so history can be viewed and old versions **restored as a draft**. Items carry effective and expiry dates, an immediate **AI-visibility switch** (staff-only content), created-by / updated-by, and archive instead of delete.

The assistant reads only what `ai_knowledge_items` / `ai_services` return: published, visible, in date, scoped to the location, overrides applied, and, for **clinical wording** (aftercare, preparation, treatment descriptions), **quote-only and only after a clinician has reviewed it** (`knowledge.clinical_review`: dentists and organisation owners). General administrative information and clinical content are therefore distinct by construction: the assistant answers the first and repeats the second verbatim, or hands over. Retrieval ranks that set with PostgreSQL full-text search. **Test Your AI** runs the same decision code without saving anything, can preview drafts and shows what was used and why other items were not. The Knowledge Centre shows, per item, whether the assistant is using it and the reason if not.

## Key patterns

- **Idempotency:** `webhook_events(source,event_id)`; `messages(practice_id,wa_message_id)`; one AI reply per inbound; `jobs.dedupe_key`.
- **Retries:** `claim_jobs()` with `FOR UPDATE SKIP LOCKED`, exponential backoff, dead-lettering.
- **Secrets:** WhatsApp tokens encrypted before insert; browser sessions have no SELECT grant on the column.
- **Least privilege:** `anon` has nothing; browser sessions get column-level grants; messaging/AI functions are service-role only; every new function revokes `public`/`anon` execute.
- **Retention:** `purge_expired_data()` runs from a daily cron route (per-practice window). Document retention policies arrive in Phase 7.

## Infrastructure and cost

Vercel (Pro recommended for per-minute cron) + Supabase (Free for development, Pro for pilot — needed for backups/PITR) + OpenAI usage + Resend free tier + optional Sentry free tier. Roughly $50–75/month at pilot scale.
