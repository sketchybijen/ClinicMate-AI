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

Key guarantees and where they are tested:

- Cross-organisation and cross-practice isolation (including two practices in one organisation): `tests/db/tenancy.test.ts`, `tests/db/rls.test.ts`.
- DB permission matrix equals `src/lib/auth/permissions.ts`: `tests/db/tenancy.test.ts` ("permission matrix").
- A client can never choose its tenant: `tests/api/practice-context.test.ts`, `tests/api/auth-guard.test.ts`, `tests/unit/validation.test.ts`.
- No self-escalation by managers/restricted staff, suspended members lose access: `tests/db/tenancy.test.ts`.
- Existing salon-era data survives migration: `tests/db/migration-backfill.test.ts`.
- Consent can never be granted without patient evidence, imports create no consent, the ledger and audit log cannot be edited: `tests/db/crm.test.ts`. Duplicate matching rules and a synthetic messy import: `tests/unit/patient-matching.test.ts`. SQL and TypeScript phone normalisation agree on one table: `tests/helpers/phone-cases.ts`.
- AI never diagnoses, never claims bookings/availability, escalates clinical and urgent messages: `tests/unit/ai-safety.test.ts`, integration tests.

Mutation check: weakening a policy (e.g. removing the "not your own row" rule) makes `tests/db/tenancy.test.ts` fail; do this occasionally after changing RLS.

## What is NOT covered

- Supabase's real GoTrue JWT handling and PostgREST (PGlite stubs `auth.uid()`); verify on the real project with a temporary user.
- Real Meta and real OpenAI behaviour (faked/mocked).
- Browser UI (no component or end-to-end browser tests yet; Phase 8).
- Load/performance and concurrency beyond the job-claim tests.

## Manual checks per phase

1. `npx supabase db push` on a **development** project; sign up two test users; confirm onboarding creates organisation, practice and location; confirm a second user cannot see the first's data.
2. Switch practices (create a second practice via SQL/RPC until the UI exists) and confirm the sidebar switcher and cookie behave.
3. Simulator (mock mode): ask opening hours, price, appointment request, "I have toothache" (handover), "my face is swollen and I can't swallow" (urgent wording).
4. `/api/health` returns `database: ok`.
