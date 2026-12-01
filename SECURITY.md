# Security

ClinicMate is designed for UK healthcare-adjacent data from the first line of code. **It must not process live patient data until the pilot-readiness checklist at the end of this file is complete** (in particular the DPIA in DATA_PROTECTION.md). Until then, development and tests use synthetic data only.

## Principles

1. **Tenant isolation in the database, not just the app.** PostgreSQL Row Level Security on every table, plus column-level grants, plus composite tenant-scoped foreign keys. Application checks exist for clear errors, never as the only control.
2. **Never trust the client for tenancy.** `organisation_id`, `practice_id`, roles and permissions are derived server-side from the signed-in user's memberships. Request bodies and query strings are never used to choose a tenant; Zod schemas strip unknown keys (tested). The active-practice cookie is only honoured if the database says the user can reach that practice.
3. **Least privilege.** `anon` has no table or function access. Browser sessions have column-level grants (no write to `practice_id`, no read of encrypted tokens). Server-only functions (`apply_ai_decision`, messaging, retention) are not executable by signed-in users. The service-role key is imported only in `server-only` modules.
4. **The AI is untrusted.** It cannot read the database or send messages; it returns JSON that code validates, then deterministic rules (which can override it) decide what happens. Patient messages are treated as untrusted text (prompt-injection resistant by construction: replies are validated for booking claims, availability claims, prices and clinical advice after generation).
5. **No clinical content in ordinary logs.** Application logs record ids, statuses and error classes, not message bodies or clinical text. Review again in Phase 8 before any live data.

## Access control

| Control | Where |
|---|---|
| Authentication | Supabase Auth (email + password); session refreshed in `src/proxy.ts` |
| Practice context | `requirePracticeContext({ permission })` in `src/lib/api/auth.ts` |
| Permission matrix | `roles`/`permissions`/`role_permissions` tables + `src/lib/auth/permissions.ts`; a test asserts they match |
| RLS | `is_practice_member()`, `has_practice_permission()`; suspended members have no access |
| Location access | `can_access_location()` (for location-scoped data: appointments and documents; patients are practice-wide) |
| Team changes | `add_practice_member()` / `members.manage`; managers cannot edit their own membership; managers cannot be location-restricted; `organisation_owner` cannot be assigned as a practice role |
| Webhooks | HMAC signature on the raw body, 1 MB cap, event dedupe |
| Cron | `Authorization: Bearer $CRON_SECRET` |

## Data protection controls in place

- Credentials: WhatsApp tokens AES-256-GCM encrypted by the app; key in `WHATSAPP_TOKEN_ENCRYPTION_KEY`; browser sessions cannot read the column.
- Encryption in transit (HTTPS via Vercel/Supabase) and at rest (Supabase-managed disk encryption).
- Idempotent webhook and job handling (no double sends).
- Retention: per-practice `data_retention_days` purge of old conversations (daily cron). Document retention policies: Phase 7.
- Rate limiting on the AI test endpoint (in-memory per instance: adequate for one operator, not a distributed defence).

## Known gaps (tracked, not hidden)

| Gap | Severity | Plan |
|---|---|---|
| ~~No audit log~~ **Built in Phase 2**: immutable `audit_logs` (changes by trigger, reads and exports by `record_audit_event`). Remaining: retention policy for the log itself, an alerting/review routine, document access logs (Phase 7) | Medium | Review procedure before pilot |
| ~~No consent ledger~~ **Built in Phase 2** (append-only, evidence required, imports can never grant, STOP honoured). Remaining: the single send-eligibility function and quiet hours/caps (Phase 5) | **High before any automated outbound messaging** | Phase 5 |
| No DPIA, no supplier register sign-off, no tested backup/restore | **Blocker for live data** | DATA_PROTECTION.md; Supabase Pro + PITR before pilot |
| Message bodies and (future) documents rely on provider encryption at rest; no application-level encryption | Accepted for MVP, revisit for documents | Phase 7 private storage + signed URLs |
| In-memory rate limiter | Low | Revisit at pilot scale |
| Automations only create tasks; they cannot message a patient. `run_automations` and `queue_marketing_message` are service-role only; the practice for "check now" comes from the session | Info | Tested (`tests/db/automations.test.ts`, `tests/api/automations-routes.test.ts`) |
| Appointments: tenant-scoped FKs, location-scoped RLS, no deletes, reminder tables and engine server-only; double-booking enforced in the database | Info | Tested (`tests/db/appointments.test.ts`, `tests/api/appointments-routes.test.ts`). The concurrency lock cannot be exercised by the single-connection test database | 
| Documents: private bucket, no storage key in the browser, one short-lived signed URL at a time, clinical gating in RLS, every download audited, deletions remove the file | Info | Tested (`tests/db/documents.test.ts`, `tests/api/documents-routes.test.ts`, `tests/unit/storage.test.ts`) against fakes; **not yet exercised against a real Supabase Storage bucket** |
| Uploaded files are not virus-scanned, and image or PDF contents are never parsed | Medium | Accept only a short list of types, cap at 25 MB, store privately, never execute or render file content inline; add scanning before a wider rollout |
| Imports: staged rows are server-only (no grants), the practice comes from the session, values never reach the audit log or the error list, and a CSV export escapes cells that a spreadsheet would run as a formula | Info | Tested (`tests/db/imports.test.ts`, `tests/api/imports-routes.test.ts`, `tests/unit/csv-import.test.ts`) |
| Integrations: credentials encrypted at rest and granted to no user, tested before being saved, decrypted only inside one adapter call; status and sync history are server-owned | Info | Tested (`tests/db/integrations.test.ts`, `tests/api/integrations-routes.test.ts`) |
| Supabase grants new tables to the API roles by default; migrations 18-22 originally relied on column grants alone, which let `integrations.credentials_encrypted` be read | **Fixed** | Every table added in Phases 5-7 now revokes all privileges from `anon` and `authenticated` first and grants back only the intended columns; a test asserts the credentials column is unreadable |
| No MFA enforcement for staff accounts | Medium | Enable Supabase MFA and require for owners/managers before pilot |
| Email: inbound webhook and provider unverified against the real service; HTML email is reduced to plain text and quoted history cut (attachments are ignored) | Medium | Verify on a development account; attachments arrive with the document hub (Phase 7) |
| No invitation email flow (members must already have an account) | Low (functional) | Phase 4 with Resend |
| Real Meta and real OpenAI never exercised | Functional | Pilot with consenting synthetic contacts first |
| Supabase `service_role` key compromise would bypass RLS | Inherent | Vercel encrypted env vars, rotation procedure below |
| Patients are practice-wide: every role with `patients.view` sees every patient of the practice, whatever its location restriction (a deliberate decision; location filtering applies to appointments and documents) | Medium | Revisit if a practice needs site-level patient privacy |

## Supplier security considerations

Each supplier receives personal data and needs a data processing agreement, UK/EEA data location (or UK IDTA/Addendum), and a security review before live data. Detail and status: DATA_PROTECTION.md (supplier register). In short: Supabase (database/auth/storage; choose the London or EU region), Vercel (hosting; function region `lhr1`), OpenAI (**use API with zero-retention/no-training terms; do not send identifiers or clinical text that is not needed**), Meta WhatsApp Cloud API (message transport; Meta processes message content), Resend (email), Sentry (scrub PII; or leave off).

## Backups and recovery

- Supabase Pro daily backups with point-in-time recovery for the pilot. Free tier has no PITR: not acceptable for live data.
- Restore drill (must be performed and recorded before the pilot): restore the latest backup into a scratch project, run `/api/health`, verify RLS tests against it.
- Back up `WHATSAPP_TOKEN_ENCRYPTION_KEY` separately (password manager). Losing it means reconnecting WhatsApp, not data loss; losing the database without a backup is data loss.
- Secret rotation: rotate `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, `WHATSAPP_APP_SECRET`/tokens on any suspected exposure; re-encrypt tokens when rotating the encryption key.

## Reporting and incident handling

Any suspected personal-data breach must be assessed within 72 hours for ICO notification (UK GDPR Art. 33). Keep an incident log (what, when, who affected, actions). Template and contact list to be created with the DPIA.

## Development hygiene

- Synthetic data only in development and automated tests (see TESTING.md). Never paste real patient data, `.env.local` or credentials into any development tool or AI assistant.
- `.env.local` is git-ignored; only `NEXT_PUBLIC_*` values reach the browser.
- Run the full test suite, typecheck and lint before every merge; DB tests execute the real migrations.

## Pilot-readiness checklist (security)

- [ ] DPIA completed and signed off (DATA_PROTECTION.md)
- [ ] Data processing agreements with each supplier; regions confirmed
- [x] Audit log in place (Phase 2); [ ] review routine defined
- [ ] Consent ledger and suppression checks in place (Phases 2, 5)
- [ ] Supabase Pro, PITR on, restore drill recorded
- [ ] MFA required for owners and managers
- [ ] Penetration-style review of RLS and API (Phase 8), including a second reviewer
- [ ] Log review: no message bodies or clinical text in logs
- [ ] Incident response procedure written and rehearsed

## Phase 8 security review (2026-12-01)

A pass over the whole application rather than one feature. What was checked, and what came of it.

| Checked | Result |
|---|---|
| Every API route called with no session, no signature and no secret | All 89 handlers refuse. `/api/health` is public by design and reports only coarse status. Now enforced by `tests/api/route-guards.test.ts`, which reads the routes off disk so a new one is covered automatically |
| Row-level security on every table | Enabled everywhere; every table a signed-in user can read has at least one policy; no policy is defined for `PUBLIC` |
| Privileges for `anon` | None, on any table |
| Secrets readable by a signed-in user | None: `integrations.credentials_encrypted` and the WhatsApp token and PIN columns are granted to nobody. `email_accounts.inbound_token` is readable by members **on purpose** — it is the practice's own inbound address, shown so staff can forward mail to it, and it routes a message rather than granting access |
| Append-only tables | No `DELETE` privilege for signed-in users on audit logs, consent records, messages, notes, lead activities, knowledge versions, documents, appointments, import runs, webhook events or jobs |
| `security definer` functions | All pin `search_path`; the engines that bypass permissions (automations, reminders, marketing sends, imports, integration credentials, webhook ingestion, purge) cannot be executed by `anon` or `authenticated` |
| Service-role usage in routes | Every use is after a permission check, and the practice always comes from the session. No route takes a practice id from the request body or query |
| Error responses | Unexpected errors return `internal_error` with no detail; the detail is logged server-side |
| Secrets in the browser bundle | Only `NEXT_PUBLIC_SUPABASE_URL`, the anon key and the app URL are public. `server-only` now guards every database module, the admin client, the job runner, the import runner and the integration sync, so a client import fails the build |

**Fixed during the review**

| Finding | Severity | Fix |
|---|---|---|
| Supabase's default privileges grant new tables to `anon` and `authenticated`. Migrations 18-22 relied on column grants alone, which left `integrations.credentials_encrypted` readable by any signed-in member of the practice, and allowed writes to columns meant to be server-owned | **High** | Every table added in Phases 5-7 now revokes all privileges from `anon` and `authenticated` before granting back only the intended columns. A schema-wide test now fails if any future table misses this |
| Four database modules could in principle be imported into client code | Low | `server-only` added to all of them |
| The mock WhatsApp sender logged the recipient's number and the first 80 characters of each message; two webhook handlers logged whole error objects, which can carry row values | Low-Medium | The mock sender now logs a character count and the last four digits only; the handlers log an error message only. This closes the Phase 1 item "AI replies and logs could include patient text" |

**Accepted, with reasons**

- `/api/health` is unauthenticated: it returns a status word and nothing else, and is needed by uptime checks.
- `email_accounts.inbound_token` is visible to practice members, as above.
- Uploaded files are not scanned for malware. Only staff can upload, only a short list of types is accepted, files are stored privately and are never rendered inline. This must be revisited before patients or third parties can upload (`PILOT_CHECKLIST.md`).
- The concurrency guard against double-booking uses an advisory lock, which the single-connection test database cannot exercise. It needs confirming on the real project.

**Not covered by this review**

Real Supabase Auth (JWT handling, MFA), real PostgREST behaviour including embedded-relationship ambiguity, real Meta, OpenAI, Resend and Supabase Storage, dependency vulnerabilities, and anything about the screens, which have never been run.
