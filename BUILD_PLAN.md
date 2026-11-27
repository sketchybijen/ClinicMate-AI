# ClinicMate AI — Build Plan

Last updated: 2026-11-27 (AI receptionist, appointment requests and handover built; simulator added)

## ClinicMate AI 2.0: revised implementation plan

Written before building the 2.0 modules, after inspecting the repository, BUILD_PLAN, ARCHITECTURE and DATABASE_SCHEMA.

### What already exists and is reused (not rebuilt)
Authentication, memberships and roles; Row Level Security and the draft/publish pattern; the WhatsApp webhook, signature checking, dedupe, delivery with retries, 24-hour window and opt-out checks; the database-backed job queue (atomic claiming, retries, dead-lettering); the AI receptionist with deterministic safety rules and validation; appointment requests (PENDING) and handovers; `customers`, `conversations`, `messages`, `appointment_requests`, `handoffs`; the Knowledge Centre with draft/publish and the AI test interface; the simulator; encryption of credentials.

### Target architecture: a modular monolith
Same Next.js app and Supabase database; each module is a folder under `src/lib/<module>` plus its routes and screens, sharing the existing auth, RLS, jobs and WhatsApp layers. No new services, no Redis, no vector database.

| Module | Status | Where it lives |
|---|---|---|
| AI Receptionist | Built | `src/lib/ai`, `src/lib/conversation` |
| Salon Knowledge Centre | Built (needs migration 9 applied) | `src/lib/knowledge`, `src/components/knowledge` |
| Staff Handover | Backend built; **screens not built** | `handoffs`, pause/resume endpoints |
| Customer CRM | Planned (Phase B) | `src/lib/crm` |
| AI Lead Management | Planned (Phase C) | `src/lib/leads` |
| Appointment Management | Planned (Phase D) | `src/lib/appointments` |
| AI Follow-up and Retention, Campaign Management | Planned (Phase E) | `src/lib/campaigns` |
| Business Insights | Planned (Phase F) | `src/lib/insights` |

### Phases, in your priority order
| Phase | Scope | Status |
|---|---|---|
| A | AI conversation quality + Knowledge Centre + test interface | **Built and tested** (this report) |
| B | Customer CRM and CSV import (+ consent ledger, audit log, export and deletion) | Next |
| C | Lead pipeline | Planned |
| D | Internal appointment management (staff, working hours, calendar, confirm/decline, reminders) | Planned |
| E | Consent-aware follow-up engine: owner-approved campaigns, then automation rules | Planned |
| F | Business insights and the new dashboard navigation | Planned |

### Schema: minimum necessary changes (reuse where possible)
| Requested table | Plan |
|---|---|
| `customers` | **Reuse and extend**: add source, first/last interaction, interested services, preferences, communication preferences. `wa_id` is already the normalised number; unique per salon so records never merge across salons |
| `customer_sources` | New: an append-only record of how each customer entered (whatsapp, csv_import with batch id, manual) |
| `customer_consents` | New: append-only consent ledger (customer, purpose service/marketing, channel, granted/withdrawn, source, evidence, timestamp, who). The current state is derived from the latest row. `customers.opted_out` stays as the fast stop flag |
| (csv import tables) | New, not in your list but required for preview and error reporting: `csv_imports` and `csv_import_rows` |
| `leads`, `lead_activities` | New |
| `staff_members`, `staff_working_hours` | New (a staff member need not be a login user) |
| `appointments`, `appointment_services` | New. `appointment_requests` stays as the intake; confirming a request creates an appointment |
| `campaigns`, `campaign_enrolments`, `automation_rules` | New, plus message templates |
| `audit_logs` | New, append-only; introduced in Phase B and written by every later module |
| `jobs` | Reuse: reminder, campaign and import job types |

Every new salon-owned table gets `salon_id`, foreign keys, indexes, status constraints and RLS using the existing membership helpers. Server-written tables follow the existing pattern (users read, service role writes through a function).

### Decisions I need from you before the relevant phase
1. **Imported contacts and messaging (Phase B/E).** A CSV import is not consent, and UK marketing rules plus WhatsApp's opt-in policy mean an imported number cannot be messaged for marketing, and in practice cannot be messaged at all outside a 24-hour window without a template and a valid basis. Plan: imported customers are stored with **no messaging consent**; consent is recorded only from evidence (customer said yes in WhatsApp, or the salon records documented consent with its source). Please confirm this is the behaviour you want.
2. **Revenue (Phase F).** Plan: show **actual** revenue only from appointments staff mark completed with an amount they entered; show **estimated** value (price list at the time) separately and labelled; never extrapolate. Confirm.
3. **WhatsApp templates (Phase E).** Any message outside the 24-hour window needs a template Meta has approved. I can build template management and the sending rules, and test with the mock provider, but **cannot verify any template with Meta until you have Developer access**. Marketing templates are also billed per message by Meta; I propose a per-salon monthly send cap, default off.
4. **Calendar (Phase D).** I propose a simple custom week and day view rather than a calendar library (no new dependency, easier to keep fast). Confirm.

### Gaps in what is already built, to schedule
- **Conversations inbox and handover screens** (original Phase 5) do not exist yet. Staff have no screen to see a handover, read a conversation or resume the AI; they only exist in the database and the simulator. This blocks real pilot use. I recommend a short "B0" before the CRM: inbox, conversation view, reply box, handover list, and email notifications. It also unlocks the Staff Handover module and the Conversations item in your navigation. Your call on order.
- Staff email notifications (Resend) are not built.
- No data-retention rule yet for appointment requests; no customer export/deletion workflow (both land in Phase B).

### Risks specific to 2.0
| Risk | Mitigation |
|---|---|
| Sending promotional WhatsApp without valid consent (legal and account-ban risk) | Consent ledger; a single eligibility function every send path must pass (consent, opt-out, window, template, quiet hours, frequency cap); tests that prove an imported or opted-out customer is never sent promotions |
| Automated follow-ups annoying customers | Frequency caps, maximum attempts, quiet hours, automatic stop on reply, booking or opt-out; owner approval is the default mode |
| Double sends from retries | Unique enrolment-step key plus the existing one-reply-per-message style constraints |
| Cost creep (Meta marketing messages, OpenAI) | Per-salon caps, AI used only for drafting and classification, message previews before sending |

## Status at a glance

| Phase | Days | Scope | Status |
|---|---|---|---|
| 1 | 1–2 | Foundation: project, DB migrations, auth, memberships, RLS | **Built and tested locally. Not deployed.** |
| 2 | 3–4 | WhatsApp Cloud API: webhook, send, dedupe, storage | **Built and tested with simulated Meta. Not tried against real Meta.** |
| 3 | 5–6 | AI service, retrieval, validation, handover rules | **Built and tested** with an offline mock engine and a faked OpenAI client. **Real OpenAI never called.** |
| 4 | 7–8 | Appointment requests, handoffs, notifications | **Mostly built:** appointment requests, handovers, pause/resume. **Not built:** staff email notifications, list/update endpoints for requests and handovers |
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

Settings > WhatsApp (pulled forward from Phase 6 at your request)
- `/dashboard/settings` with a WhatsApp connection card: status badge, saved number, connect/update form (owner/admin only; staff see read-only text), webhook details for Meta, and a test-mode banner. Overview card links to it. Status wording is a tested pure function so "connected" is only shown for Meta-verified connections.
- Verified end to end on your real Supabase project with a temporary test user (since deleted): page renders, connect works in mock mode and saves as "pending", token stored encrypted and never in the page or API response, signed-in sessions cannot read the token column, staff get 403 and no form.
- The rest of Settings (salon details, hours, policies, AI toggle, staff) is still Phase 6.

One-click WhatsApp connect (Meta Embedded Signup), built at your request
- Settings shows a **Connect WhatsApp with Facebook** button when the Meta app id, configuration id, app secret and live mode are all set; otherwise the manual form is shown. When the button is shown the manual form is kept under "Enter details manually instead".
- Server flow (`POST /api/onboarding/whatsapp/embedded`): exchange code for token, prove the token reaches the claimed number, subscribe the app to the customer's WhatsApp account, register the number, save encrypted. Browser-supplied ids are never trusted.
- Migration 6 adds `registration_pin_encrypted` and `connected_via` (not readable by browser sessions).
- **Not verified against real Meta.** Needs a Meta app approved as a Tech Provider (business verification and app review, days to weeks). Tested against a faked Meta: 24 tests.

AI receptionist, appointment requests and handover (Phases 3-4, built together)
- AI service with a versioned prompt (`receptionist.v1`), strict JSON contract, per-salon knowledge retrieval (full-text FAQ ranking), conversation history, and a provider switch (`AI_MODE=mock|live`).
- Deterministic safety layer in code: handover rules for complaints, refunds, allergies or reactions, change/cancel and "speak to a person" (the model is not even called); reply validation against invented prices, booking claims, availability claims and medical advice; safe fallback plus handover on any model failure.
- Appointment collection across turns with server-side validation of service, date (salon time zone, not in the past) and time; saved as `PENDING`; the confirmation wording is fixed in code and never claims a booking.
- Handovers open automatically and pause the AI; `POST /api/conversations/[id]/pause` and `/resume` (resume also resolves the open handover).
- `apply_ai_decision` applies a whole turn in one transaction and is idempotent, so a retry cannot create a second reply, handover or request.
- WhatsApp provider split: `mockWhatsAppProvider` and `liveWhatsAppProvider` behind one interface, chosen by `WHATSAPP_MODE`.
- In-app **simulator** (`/dashboard/simulator`, mock mode only): chat as a test customer through the real signed-webhook path; only Ofcom's reserved test numbers (447700900000-447700900999) can be used. `npm run check:env` reports which variables are set for mock and live.
- Simulator "Load sample salon information" button (only into a salon with no services or FAQs).
- Tests: 449 in total, including 41 full-conversation scenarios on real SQL (FAQs, prices, appointment requests, complaints, handover, pause/resume, salon isolation, manipulated model output). Safety and handover rules are mutation-checked.

## Outstanding tasks

Apply to your Supabase project (SQL Editor, in order)
- [ ] `20261127000007_ai_decisions.sql` (**required** for AI replies, handovers and appointment requests)
- [ ] `20261127000008_message_arrival_time.sql` (**required**; fixes message ordering)
- [ ] `20261127000006_embedded_signup.sql` (only for one-click connect; optional)
- Already applied on your project (checked): migrations 1-5.

Next
- [ ] Try the real OpenAI engine: set `OPENAI_API_KEY`, `AI_MODE=live`, confirm the model name, and run the simulator scenarios again. Nothing about real-model behaviour is verified yet.
- [ ] Staff notifications by email (Resend) for new handovers and appointment requests.
- [ ] `GET /api/appointment-requests`, `PATCH /api/appointment-requests/[id]`, `GET /api/handoffs`, `PATCH /api/handoffs/[id]` and the dashboard screens for them (Phases 4-5).

Phase 1 leftovers
- [ ] Deploy to Vercel and create the real Supabase project (needs your accounts — see "External credentials").
- [ ] Make your Meta app a Tech Provider (see WHATSAPP_SETUP.md) to enable one-click connect.
- [ ] Phase 2 against real Meta: follow WHATSAPP_SETUP.md with a Meta test number.
- [ ] Re-run the RLS suite against a real Supabase instance (`supabase start`, needs Docker running).

Everything else: phases 5–7 above.

## Change requests

- 2026-11-27: UK address verification and UK phone validation added to scope (migration 4, `src/lib/validation/uk.ts`, `src/lib/address/postcode.ts`). Postcode existence is verified; street-level verification is deliberately out (paid service). **Migration 4 must be run on any Supabase project that already has migrations 1-3.**

## Known bugs / limitations

- No known functional bugs. Limitations:
- The dashboard sidebar lists only Overview; other screens are added as they are built (no dead links).
- Onboarding shows WhatsApp as "not connected". The connect flow (`POST /api/onboarding/whatsapp`) arrives in Phase 2.
- Staff are not notified when a handover or appointment request arrives (no email yet) and there is no dashboard screen for them yet. They can be seen in the database and in the simulator.
- The mock AI is a rule-based stand-in, not a language model. It understands a limited set of phrasings.
- Keyword handover rules are English only and deliberately over-trigger.
- A model paraphrasing a policy that contains a price or the word "confirmed" triggers the safe fallback, because only verbatim quotes are exempt.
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
13. **The model only decides what is said; application code decides what happens.** Handovers, appointment requests, pausing and sending are executed by code from validated data, never directly from model output.
14. **Sensitive topics never reach the model.** Deterministic rules answer allergy, complaint, refund, change/cancel and "speak to a person" with fixed wording and a handover. A false alarm is cheap; a missed allergy is not.
15. **Salon-authored text may be quoted verbatim** even if it contains an amount or the word "confirmed". Anything else the model writes is checked.
16. **Live AI never falls back to the mock.** A missing key produces a safe holding message plus a visible handover.
17. **Messages are ordered by our arrival time**, not WhatsApp's whole-second timestamp (migration 8), so conversation history always reaches the model in order.
18. **The simulator only exists in mock mode and only uses reserved test numbers**, so it cannot touch real customers or real WhatsApp.

## Risks and blockers

| Risk | Impact | Mitigation / action |
|---|---|---|
| Project folder is inside OneDrive | OneDrive syncing `node_modules` and `.next` is slow and can corrupt installs | Move the project outside OneDrive (e.g. `C:\dev\ClinicMate-AI`) or exclude those folders from sync. **Your call.** |
| Vercel Hobby cron is once per day | Failed-job retries would be slow | Pro plan ($20/mo) allows per-minute cron, or use a free external pinger. Decide before Phase 2 goes live. |
| Docker daemon is not running here | RLS verified against PGlite, not real Supabase | Start Docker Desktop and run the suite against `supabase start` before the pilot. |
| Meta policy on AI chatbots in WhatsApp Business | A business-specific receptionist should be allowed, but Meta's terms on AI bots have been changing | Re-read the current WhatsApp Business Solution terms before the pilot. I have not verified this against Meta. |
| Personal data and health-adjacent data (allergy mentions) sent to OpenAI | UK GDPR obligations (privacy notice, processor agreement) | Pilot salon must give customers a notice. Sign OpenAI's DPA. Prompts forbid asking for health info and escalate such mentions. |
| The offline "AI" is not a language model | A good simulator result does not prove a real model will behave well | Run the same scenarios with `AI_MODE=live` and a real key before the pilot. Validation and handover rules apply identically, but phrasing, understanding and prompt-injection resistance are untested |
| OpenAI model name and options unverified | The placeholder model in `.env.example` may not be current | Confirm with OpenAI; the code avoids options some newer models reject |
| Keyword handover rules over-trigger | Some routine messages will go to staff | Intentional. Review real conversations in the pilot and tune |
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

## Phase 3-4 report (AI receptionist, appointment requests, handover)

**Built:** see "AI receptionist, appointment requests and handover".

**Files:** migrations 6-8; `src/lib/ai/*` (types, safety, knowledge, dates, templates, receptionist, providers, prompts); `src/lib/database/{ai,simulator,whatsapp-accounts}.ts`; `src/lib/whatsapp/{simulate,embedded-signup}.ts`; routes `api/conversations/[id]/{pause,resume}`, `api/dev/simulator`; `dashboard/simulator`; `scripts/check-env.mjs`; tests and docs.

**Tests run:** `npm test` 449 passed; typecheck, lint, production build clean; safety and handover rules mutation-checked; temporary-user checks against your real Supabase project (signed webhook, ingestion, storage, simulator page, role guards, honest failure reporting).

**Corrections made along the way:** message ordering bug (fixed by migration 8); the safety check wrongly rejecting a salon's own deposit policy (now allows verbatim quotes); the simulator's test-number range was too wide (now exactly Ofcom's reserved range).

**What is NOT verified:** real OpenAI behaviour; real Meta; the AI reply path on your real database until migrations 7 and 8 are applied.

**Next:** apply migrations 7 and 8, try the simulator, then Phase 5 (dashboard inbox, request and handover screens, notifications).

## Phase A report (AI conversation quality and Knowledge Centre)

**Why the AI over-escalated (found by inspecting the code):** (1) the decision code forced a handover whenever the model said "unknown", and the prompt told the model to hand over whenever it was not fully confident; (2) every handover paused the AI permanently, so one unanswerable question silenced all later answers; (3) FAQ search required every word to match, searched only the current message, ignored synonyms, and services were never searched; (4) the offline engine saw only the last message, so follow-ups like "what about infills?" could not work; (5) the refund rule fired on any mention, including policy questions; (6) the customer's name was cleared after each request, so it was asked again.

**Implemented**
- Conversation memory: recent history reaches the model and retrieval; follow-ups, pronouns ("those", "that") and short topic-carrying messages are understood; details already collected are never re-asked (including the name across requests).
- Retrieval: PostgreSQL full-text search with OR semantics across services, FAQs and custom notes, a synonym table (infill/refill/top up, walk-in/drop in/turn up, mani, pedi and more), recent-conversation context, and the owner's own "also known as" keywords. Several records can match. One salon's data only.
- Handover behaviour: unclear questions get a clarifying question; unavailable information gets an honest answer, a next step and a follow-up request to the team **without pausing the AI**; sensitive topics (human request, complaint, refund request, allergy or reaction, change/cancel) still hand over and pause, by deterministic rules that run before the model. A refund policy question is now answered, a refund request is handed over.
- Prompt v2 (v1 kept): answer first, use the conversation, clarify, escalate only when information is genuinely unavailable.
- Knowledge Centre: business details, opening hours, parking and directions, services (price, duration, category, description, additional information, "also known as", on/off), FAQs, policies (cancellation, deposit, late arrival, refund, payment methods, preparation, booking instructions), custom information (information, promotions with optional end date, instructions).
- Draft and published: customers are only ever answered from published information. Edits are saved as drafts and applied atomically by `publish_knowledge`, validated first (errors block, warnings advise); drafts can be discarded; "last edited" and "last published" are shown. Users can no longer write live columns directly. Deleting takes effect immediately.
- Test Your AI Receptionist: private, saves nothing, shows which of your records the answer used, what was searched, and whether it would hand over, ask the team to follow up, or create a pending request; optional preview of unpublished changes; rate limited.
- Settings API narrowed to non-knowledge fields.

**Files:** migration `20261127000009_knowledge_centre.sql`; `src/lib/ai/{retrieval,sources,sample-data,receptionist,safety,knowledge,types}.ts`, `providers/mock.ts`, `prompts/receptionist.v2.ts`; `src/lib/knowledge/*`; `src/lib/validation/knowledge.ts`; `src/lib/api/{knowledge-crud,rate-limit}.ts`; `src/lib/database/{ai,messaging,simulator}.ts`; routes `api/{services,faqs}`, `api/knowledge/*`; screens `dashboard/knowledge` and `dashboard/knowledge/test`; `src/components/knowledge/*`; tests and docs.

**Database migrations:** 9 (Knowledge Centre). Also required and not yet confirmed applied on your project: 8. Migration 7 is applied.

**Tests:** 591 passing. Highlights: 41 full-conversation scenarios on real SQL including your 11 acceptance cases (lash extension prices, the infills follow-up, opening hours, walk-ins, different wording, an unanswered question, a human request, a complaint, a price change published and used by a new conversation, cross-salon isolation); 22 database tests for drafts, publishing, discarding, roles and retrieval; the production knowledge loader against a fake client (mutation-checked); route, validation and money tests.

**Not verified:** migration 9 on your real Supabase project (not applied); the new screens in a browser; the real OpenAI model (prompt v2 never run live).

**Outstanding:** apply migrations 8 and 9; conversations inbox and handover screens; staff notifications; the 2.0 modules above.

**Next recommended task:** your decisions on the four questions above, then either "B0" (inbox, handover screens, notifications) or Phase B (Customer CRM and CSV import).
