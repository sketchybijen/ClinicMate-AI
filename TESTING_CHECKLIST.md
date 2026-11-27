# Testing Checklist

Run everything: `npm test` · types: `npm run typecheck` · lint: `npm run lint` · build: `npx next build`.

Legend: ✅ automated and passing · 🟡 partly covered · ⬜ not built yet · 🧪 needs real credentials (manual)

## Security and data isolation

| Check | Status | Where |
|---|---|---|
| Salon A cannot read Salon B rows in any table | ✅ | tests/db/rls.test.ts |
| Salon A cannot insert/update/delete Salon B rows | ✅ | same |
| Cannot change `salon_id` or forbidden columns | ✅ | same |
| Anonymous role has no table access | ✅ | same |
| WhatsApp token unreadable by browser sessions | ✅ | same |
| Browser sessions cannot forge messages/customers/requests/handoffs | ✅ | same |
| Role rules (staff vs admin vs owner) | ✅ | same |
| Unauthenticated API calls get 401 | ✅ | tests/api/auth-guard.test.ts |
| Staff cannot change settings (403) | ✅ | same |
| API input validation, malformed JSON, no salon_id smuggling | ✅ | tests/api, tests/unit/validation |
| Unexpected errors do not leak internals | ✅ | tests/api |
| Token encryption round-trip, tamper detection | ✅ | tests/unit/crypto |
| Service-role key never in the browser bundle | 🟡 `server-only` guard fails the build if imported client-side; add a bundle grep in CI | |
| Real Supabase RLS run (not PGlite) | 🧪 | needs Docker + `supabase start` |
| Rate limiting | ⬜ Phase 6 | |

## Database

| Check | Status |
|---|---|
| Webhook event, message and job dedupe constraints | ✅ |
| One AI reply per inbound message | ✅ |
| One open handoff per conversation | ✅ |
| Job claim is exclusive; retries stop at max attempts | ✅ |
| Retention purge | ✅ |

## WhatsApp (Phase 2) ⬜ · AI (Phase 3) ⬜ · Appointment requests (Phase 4) ⬜ · Dashboard flows (Phase 5) ⬜

Scenarios to cover, from the product brief: valid/invalid signatures, duplicate webhooks, correct salon by `phone_number_id`, retries on Meta errors, 24-hour window; correct salon data and prices in replies, unknown-question fallback, no invented availability, never auto-confirm, complaint/human/allergy handover, paused conversations get no AI reply; required appointment fields, PENDING on creation, staff status updates, exact confirmation wording.

## Manual smoke test of Phase 1 (needs Supabase project)

1. Sign up, confirm email, land on onboarding.
2. Finish onboarding, land on Overview with zero counts.
3. Sign out, sign in, use forgot-password.
4. Visit `/dashboard` signed out: redirected to login.
