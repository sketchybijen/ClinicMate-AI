# ClinicMate AI — Build Plan

Last updated: 2026-11-27 (end of Phase 2, Days 3–4)

## Status at a glance

| Phase | Days | Scope | Status |
|---|---|---|---|
| 1 | 1–2 | Foundation: project, DB migrations, auth, memberships, RLS | **Built and tested locally. Not deployed.** |
| 2 | 3–4 | WhatsApp Cloud API: webhook, send, dedupe, storage | **Built and tested with simulated Meta. Not tried against real Meta.** |
| 3 | 5–6 | AI service, retrieval, validation, handover rules | Not started |
| 4 | 7–8 | Appointment requests, handoffs, notifications | Not started |
| 5 | 9–10 | Dashboard: inbox, requests, manual reply, pause/resume | Not started (overview + login + onboarding done) |
| 6 | 11–12 | Services/FAQ/settings UI, opt-out, rate limits, retention | Not started (settings API done) |
| 7 | 13–14 | End-to-end testing, pilot salon | Not started |

## Completed tasks

Phase 1
- Next.js 16 (App Router, TypeScript strict) + Tailwind 4 + shadcn/ui + Lucide scaffolded at repo root.
- All 14 tables created through 3 migrations in `supabase/migrations/` (see DATABASE_SCHEMA.md).
- Row Level Security on every table, plus column-level grants (browser sessions cannot read WhatsApp tokens, cannot forge messages/requests/handoffs, cannot change `salon_id`).
- Onboarding RPC `create_salon_with_owner` (SECURITY DEFINER, identity from `auth.uid()`).
- Job-queue claim function (`FOR UPDATE SKIP LOCKED`), FAQ full-text search function, dashboard summary function, retention purge function.
- Supabase Auth: login, sign-up, forgot/reset password, email-link callback, session refresh in `proxy.ts`.
- Onboarding screen (salon name, category, address, hours, owner) and Overview screen with real data.
- API: `GET /api/health`, `POST /api/onboarding/salon`, `GET /api/dashboard/summary`, `GET|PATCH /api/settings`. Standard response envelope, zod validation, membership-derived salon scoping.
- AES-256-GCM encryption helper for WhatsApp tokens.
- 84 automated tests (66 database/RLS against real SQL via PGlite, 18 unit/API).

Phase 2
- Webhook `GET` verification and `POST` with HMAC signature check on the raw body, 1 MB cap.
- Atomic ingestion (`ingest_inbound_message`): dedupe, customer, conversation, message, unread count, job, all in one transaction.
- Delivery receipts with forward-only status; staff reply API with 24-hour window and opt-out checks; outbound delivery with retries and backoff.
- Job runner (claim, retry, dead-letter), `after()` processing after the 200, cron safety-net routes.
- `POST /api/onboarding/whatsapp` (encrypted token, live credential check, honest "pending" in mock mode, one-number-one-salon).
- Inbound gate: paused, AI-off, opted-out and already-answered messages never get an automatic reply. The AI itself arrives in Phase 3.
- `scripts/simulate-whatsapp.mjs` to send signed fake webhooks locally (clearly labelled as simulation).
- 236 automated tests in total (84 database, 152 unit/route).

## Outstanding tasks

Phase 1 leftovers
- [ ] Deploy to Vercel and create the real Supabase project (needs your accounts — see "External credentials").
- [ ] Apply migrations 4 and 5 to your Supabase project (SQL Editor), then run the simulator for a first real-database test.
- [ ] Phase 2 against real Meta: follow WHATSAPP_SETUP.md with a Meta test number.
- [ ] Re-run the RLS suite against a real Supabase instance (`supabase start`, needs Docker running).

Everything else: phases 2–7 above, plus the remaining required docs being filled in as each phase lands (AI_PROMPTS.md is a design stub until Phase 3).

## Change requests

- 2026-11-27: UK address verification and UK phone validation added to scope (migration 4, `src/lib/validation/uk.ts`, `src/lib/address/postcode.ts`). Postcode existence is verified; street-level verification is deliberately out (paid service). **Migration 4 must be run on any Supabase project that already has migrations 1-3.**

## Known bugs / limitations

- No known functional bugs. Limitations:
- The dashboard sidebar lists only Overview; other screens are added as they are built (no dead links).
- Onboarding shows WhatsApp as "not connected". The connect flow (`POST /api/onboarding/whatsapp`) arrives in Phase 2.
- Inbound messages are stored but not answered until Phase 3 (no AI yet). This is intentional and tested (`awaiting_ai`).
- Only text is read. Images, voice notes and other types are stored as `[image]` etc. with no body.
- A job left `processing` after a crash on its final attempt is not re-claimed (rare; visible in the `jobs` table).
- WhatsApp has no idempotency key: a crash between Meta accepting a send and us saving its id can cause one duplicate message on retry.
- A delivery receipt that arrives before we save the sent message's id is dropped (status stays `sent`).
- Cron is daily on Vercel Hobby, so only the immediate `after()` run retries quickly.
- A user can belong to only one salon in the MVP (enforced in `create_salon_with_owner`; the dashboard uses the oldest membership).
- `purge_expired_data()` does not yet delete old appointment requests. Decide the retention rule in Phase 6.

## External credentials required

| Needed for | Account | What I need from you | When |
|---|---|---|---|
| Database + auth | Supabase | Project URL, anon key, service-role key | Before deploying Phase 1 |
| Hosting | Vercel | Account linked to the Git repo | Before deploying Phase 1 |
| WhatsApp | Meta for Developers + WhatsApp Business Account | **App Secret**, test-number access token, phone number ID (verify token and encryption key are generated locally) | Now, to verify Phase 2 with real Meta |
| AI | OpenAI | API key with billing enabled | Phase 3 |
| Email | Resend | API key + verified sending domain | Phase 4 |
| Errors (optional) | Sentry | DSN | Phase 6 |

Until these exist, WhatsApp and AI run in `mock` mode, clearly labelled, and nothing is claimed as verified against the real service.

## Decisions made

1. **Background processing without Redis.** Inbound webhooks insert a row in `jobs`, return 200, and process via Next's `after()`. A cron route re-claims failed/stuck jobs. Retries use exponential backoff in the `jobs` table.
2. **App-level token encryption** (AES-256-GCM, key in env) rather than pgsodium/Vault, to stay portable and testable.
3. **One conversation per customer per salon** (a WhatsApp thread), with a `collected_fields` JSON draft for the appointment being gathered.
4. **Salon scoping from membership, never from the request.** Browser-facing APIs use the user's session client (RLS enforced). The service-role client is only for the webhook, worker and cron, always with an explicit server-derived `salon_id`.
5. **RLS tested without Docker** using PGlite (in-process Postgres) running the real migrations with a stub of Supabase's `auth` schema.
6. **Next.js 16 conventions**: `proxy.ts` instead of middleware, async route params, `cacheComponents` turned off (the scaffold enabled it; it conflicts with cookie-based dynamic pages and gives no benefit here).
7. **Preferred date stored as a real `date`**; the AI must resolve "next Friday" to an ISO date using the salon's timezone or ask again.
8. **Roles**: owner / admin / staff. Staff can handle conversations, requests and handovers. Owners and admins edit services, FAQs, settings. Only owners manage the team.

9. **Messages are processed after the response with `after()`**, backed by the `jobs` table and a cron sweep, instead of an external queue (no Redis, no extra service).
10. **Orchestration logic is separated from storage** (small store interfaces), so retry, window, opt-out and routing rules are unit-tested without a database; atomic multi-step writes live in SQL functions, tested on real SQL.
11. **Webhook acknowledges unknown phone numbers with 200** and stores nothing, so Meta does not retry for days and no data crosses salons.
12. **Mock mode never claims success**: sends are tagged `wamid.MOCK.`, and a mock-mode connection is saved as `pending`.

## Risks and blockers

| Risk | Impact | Mitigation / action |
|---|---|---|
| Project folder is inside OneDrive | OneDrive syncing `node_modules` and `.next` is slow and can corrupt installs | Move the project outside OneDrive (e.g. `C:\dev\ClinicMate-AI`) or exclude those folders from sync. **Your call.** |
| Vercel Hobby cron is once per day | Failed-job retries would be slow | Pro plan ($20/mo) allows per-minute cron, or use a free external pinger. Decide before Phase 2 goes live. |
| Docker daemon is not running here | RLS verified against PGlite, not real Supabase | Start Docker Desktop and run the suite against `supabase start` before the pilot. |
| Meta policy on AI chatbots in WhatsApp Business | A business-specific receptionist should be allowed, but Meta's terms on AI bots have been changing | Re-read the current WhatsApp Business Solution terms before the pilot. I have not verified this against Meta. |
| Personal data and health-adjacent data (allergy mentions) sent to OpenAI | UK GDPR obligations (privacy notice, processor agreement) | Pilot salon must give customers a notice. Sign OpenAI's DPA. Prompts forbid asking for health info and escalate such mentions. |
| WhatsApp 24-hour window | Free-form replies are only allowed within 24h of the customer's last message | Enforced in send logic in Phase 2; staff see a clear warning when the window has closed. |
| Estimated cost | Must stay under $200/mo | Supabase Pro $25 + Vercel Pro $20 + OpenAI ~$5–30 pilot + Resend free + Sentry free ≈ $50–75/mo, plus Meta per-conversation fees (low at pilot volume). |

## Phase 1 report

**Built:** see "Completed tasks".

**Files:** `supabase/migrations/*` (3), `src/lib/{env,api/*,supabase/*,security/crypto,validation/salon,database/dashboard}.ts`, `src/proxy.ts`, `src/app/(auth)/*`, `src/app/auth/callback`, `src/app/onboarding`, `src/app/dashboard/{layout,page}.tsx`, `src/app/api/{health,onboarding/salon,dashboard/summary,settings}`, `src/components/{dashboard,settings}/*`, `tests/*`, config files and docs.

**Tests run:** `npm test` (84 passed), `npx tsc --noEmit` (clean), `npx next build` (succeeds), `npx eslint` (clean), plus a dev-server smoke test (401 on protected APIs, redirect to /login for protected pages, health reports degraded without a database).

**What is NOT verified:** anything against a real Supabase project (sign-up emails, session cookies end to end, GoTrue behaviour), the browser UI, and deployment. These need your credentials.

## Phase 2 report

**Built:** see "Completed tasks, Phase 2".

**Files:** `supabase/migrations/20261127000005_whatsapp_messaging.sql`; `src/lib/whatsapp/*` (signature, parse, client, window, delivery, ingest); `src/lib/jobs/*`; `src/lib/conversation/processor.ts`; `src/lib/database/messaging.ts`; `src/lib/api/cron.ts`; `src/lib/validation/whatsapp.ts`; routes `api/webhooks/whatsapp`, `api/onboarding/whatsapp`, `api/conversations/[id]/reply`, `api/cron/{jobs,purge}`; `scripts/simulate-whatsapp.mjs`; `vercel.json`; tests and docs.

**Tests run:** `npm test` 236 passed; typecheck, lint and production build clean; signature check mutation-tested (tests fail when it is broken); live HTTP smoke test against the running server and your Supabase project.

**What is NOT verified:** anything against Meta (inbound, sends, receipts, credential check); the full write path on your real Supabase until migration 5 is applied.

**Next phase (3):** AI service: prompt files, salon knowledge retrieval, intent and structured output, server-side validation and safety rules, fallbacks, handover rules, pause/resume endpoints. It plugs into the existing inbound gate.
