# Testing

`npm test` runs everything with no external services (Vitest). `npm run typecheck`, `npm run lint` and `npx next build` must also pass before a phase is considered done.

## Synthetic data only

All fixtures use invented practices ("Elm Street Dental", "Riverside Dental Care"), invented people ("Synthetic Patient") and reserved/fake numbers (WhatsApp test numbers 447700900000–447700900999). No real patient data or credentials are used or needed. Do not add real data to fixtures.

## Layers

| Folder | What it proves | How |
|---|---|---|
| `tests/db/` | Tenancy, RLS, column grants, roles/permissions, composite FKs, publish workflow, messaging functions, **migration backfill from the salon-era schema**, **patient CRM** (`crm.test.ts`: consent ledger, audit log immutability and no-values rule, duplicate-safe WhatsApp ingestion, search, timeline, export, erasure, match reviews, retention) | **Real migrations** applied to an in-process Postgres (PGlite) with Supabase's roles and `auth.uid()` stubbed; each test runs as `anon`, a signed-in user or the service role |
| `tests/api/` | Route handlers: authentication, permission checks, validation, envelopes, tenancy derivation (spoofed practice ids/cookies), webhook, simulator | Handlers called directly with fake Supabase/auth |
| `tests/unit/` | Permission matrix invariants, validation, AI safety rules, retrieval, providers, WhatsApp parsing/signature/status, crypto | Pure functions |
| `tests/integration/` | End-to-end receptionist pipeline against the real schema (webhook → job → AI → decision → reply) with the mock engine | PGlite + real functions |
| `tests/e2e/` | One patient from first email to erasure, across every module: inbound email → assistant suggestion → staff reply → follow-up task → appointment → reminder → clinical document → STOP → export and erasure | PGlite + the real migrations and functions, in sequence. **Not a browser test** |

Key guarantees and where they are tested:

- Cross-organisation and cross-practice isolation (including two practices in one organisation): `tests/db/tenancy.test.ts`, `tests/db/rls.test.ts`.
- DB permission matrix equals `src/lib/auth/permissions.ts`: `tests/db/tenancy.test.ts` ("permission matrix").
- A client can never choose its tenant: `tests/api/practice-context.test.ts`, `tests/api/auth-guard.test.ts`, `tests/unit/validation.test.ts`.
- No self-escalation by managers/restricted staff, suspended members lose access: `tests/db/tenancy.test.ts`.
- Existing salon-era data survives migration: `tests/db/migration-backfill.test.ts`.
- Consent can never be granted without patient evidence, imports create no consent, the ledger and audit log cannot be edited: `tests/db/crm.test.ts`. Duplicate matching rules and a synthetic messy import: `tests/unit/patient-matching.test.ts`. SQL and TypeScript phone normalisation agree on one table: `tests/helpers/phone-cases.ts`.
- AI never diagnoses, never claims bookings/availability, escalates clinical and urgent messages: `tests/unit/ai-safety.test.ts`, integration tests.

### Whole-system checks (Phase 8)

- `tests/db/security-invariants.test.ts` checks the **schema as a whole**, so a table added later cannot miss the protections: row-level security on every table, no privileges for anonymous callers, no delete on append-only tables, secrets not readable by signed-in users, staging tables unreachable, every `security definer` function pinning its `search_path`, and the server-only engines not callable from the browser.
- `tests/api/route-guards.test.ts` finds every `route.ts` on disk and calls each exported method with no session, no signature and no secret. Nothing may answer with a success status except `/api/health`. A route added later is covered automatically.

Mutation check: weakening a policy (e.g. removing the "not your own row" rule) makes `tests/db/tenancy.test.ts` fail; do this occasionally after changing RLS.

## What is NOT covered

- Supabase's real GoTrue JWT handling and PostgREST (PGlite stubs `auth.uid()`); verify on the real project with a temporary user.
- Real Meta and real OpenAI behaviour (faked/mocked).
- **Browser UI: there are still no browser tests.** The end-to-end suite exercises the system through the database and the real functions, not through the screens, and no screen has been opened in a browser. Browser testing needs a live Supabase project with the migrations applied; the manual pass is in `PILOT_CHECKLIST.md` section 7.
- Load/performance and concurrency beyond the job-claim tests.

## Manual checks per phase

1. `npx supabase db push` on a **development** project; sign up two test users; confirm onboarding creates organisation, practice and location; confirm a second user cannot see the first's data.
2. Switch practices (create a second practice via SQL/RPC until the UI exists) and confirm the sidebar switcher and cookie behave.
3. Simulator (mock mode): ask opening hours, price, appointment request, "I have toothache" (handover), "my face is swollen and I can't swallow" (urgent wording).
4. `/api/health` returns `database: ok`.
5. Documents (needs the `patient-documents` bucket and `STORAGE_MODE=live`): upload a file, open it, confirm the audit log records the download, delete it, run `/api/cron/purge` and confirm the file has left the bucket.
6. Import: run the wizard with a synthetic CSV of ~50 rows including deliberate problems; confirm the problem rows are reported by row number and that likely duplicates land in the review queue.
7. Reminders: book an appointment for tomorrow, set the reminder's `due_at` to the past, call `/api/cron/reminders` with the cron secret, and confirm the message is queued (mock mode) and that cancelling the appointment skips it.

## Counts

At the end of Phase 8: **62 test files, 1,467 tests**, all passing, with no external service reachable from the suite.
