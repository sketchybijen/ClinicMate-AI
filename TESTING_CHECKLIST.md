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

## WhatsApp (Phase 2)

| Check | Status | Where |
|---|---|---|
| Valid message is stored for the right salon | ✅ | tests/api/whatsapp-routes, tests/db/messaging |
| Invalid or missing signature rejected (401), nothing stored | ✅ (mutation-checked) | tests/api/whatsapp-routes, tests/unit/whatsapp-signature-parse |
| Meta verify-token handshake | ✅ | tests/api/whatsapp-routes; also verified over real HTTP |
| Duplicate webhooks ignored (no double message, unread, or job) | ✅ | tests/db/messaging |
| Correct salon by phone_number_id; unknown number discarded | ✅ | tests/unit/delivery-and-jobs |
| Delivery receipts update status, never regress, duplicates ignored | ✅ | tests/db/messaging |
| Outgoing send request shape, error classification | ✅ (against a faked Meta) | tests/unit/whatsapp-client |
| Failed sends retried with backoff; permanent errors not retried; dead after max attempts | ✅ | tests/unit/delivery-and-jobs |
| Message never sent twice | ✅ | tests/unit/delivery-and-jobs, tests/db/messaging |
| 24-hour window enforced (API and delivery) | ✅ | tests/api, tests/unit |
| Paused / AI-off / opted-out conversations get no automatic reply | ✅ | tests/unit/delivery-and-jobs |
| Staff reply API: scoping, validation, honest status | ✅ | tests/api/whatsapp-routes |
| Cron endpoints reject missing/wrong secret | ✅ | tests/api/whatsapp-routes; verified over real HTTP |
| Settings page: renders, connect saves pending in mock mode, token encrypted and never exposed, staff read-only | ✅ run against real Supabase with a temporary user | manual end-to-end script (not kept in repo) |
| Status wording rules | ✅ | tests/unit/whatsapp-status |
| One-click connect server flow: step order, spoofed ids rejected, failures at each step, secrets never in errors/responses, encrypted storage | ✅ against a faked Meta | tests/unit/embedded-signup, tests/api/embedded-signup-route |
| One-click connect with **real Meta** (pop-up, code exchange, subscribe, register) | 🧪 not run | needs Tech Provider app |
| Credentials accepted/rejected by **real Meta** | 🧪 not run | needs Meta credentials |
| Real inbound message and real send/receipt round trip | 🧪 not run | needs Meta test number |
| Full receive path on real Supabase | 🧪 not run | needs migration 5 applied |

## AI receptionist (full conversations on real SQL: tests/integration/receptionist-pipeline.test.ts)

| Check | Status |
|---|---|
| Correct salon information used; FAQ answers come from that salon's FAQs | ✅ |
| Prices accurate (including "from" prices); a service with no price never gets an invented one | ✅ |
| Opening hours, address, deposit and cancellation policy from the salon's settings | ✅ |
| "Cancellation policy" question does not trigger a cancellation handover | ✅ |
| Unknown questions give the fallback message and open a handover | ✅ |
| Appointment availability is never invented (reply validator and conversation tests) | ✅ |
| Appointments are never confirmed or claimed as booked | ✅ |
| Complaint, refund, allergy/reaction, change/cancel, "speak to a person" each open the right handover, pause the AI and never call the model | ✅ (mutation-checked) |
| No automatic reply while paused; replies resume after staff resume | ✅ |
| No automatic reply when the salon turned AI off or the customer opted out | ✅ |
| Same message delivered twice creates one reply, one request | ✅ |
| Salon A's data never reaches salon B's answers or the model | ✅ |
| A manipulated or broken model (claims a booking, invents a price or slot, gives medical advice, bad JSON, thrown error, missing key) is replaced with a safe message and a handover | ✅ (mutation-checked) |
| Real OpenAI: quality, phrasing, prompt-injection resistance | 🧪 not run, needs `OPENAI_API_KEY` |

## Appointment requests

| Check | Status |
|---|---|
| Service, date, time and name collected across turns; request saved only when complete | ✅ |
| Saved as PENDING with the customer's WhatsApp number | ✅ |
| Customer receives the exact required wording plus a summary with the full date | ✅ |
| Invalid service, past date, junk name rejected; invalid fields asked for again | ✅ |
| Side questions mid-booking keep collected details | ✅ |
| Request visible to the salon's staff under RLS, staff can update the status, other salons cannot see it | ✅ |
| Dashboard screen for requests | ⬜ Phase 5 |
| Staff email notification | ⬜ not built |

## Simulator and configuration

| Check | Status |
|---|---|
| Simulator answers 404 in live mode; owners/admins only; reserved test numbers only | ✅ |
| Simulator sends a correctly signed message through the real webhook handler | ✅ |
| Simulator against your real Supabase project: page, state, signed webhook, storage, role guards, honest failure message | ✅ (temporary user, deleted afterwards) |
| Mock/live switch for WhatsApp and for AI is configuration only; live AI without a key never falls back to the mock | ✅ |
| Full simulated conversation on your real Supabase project | 🧪 needs migrations 7 and 8 applied |
| Dashboard flows (inbox, manual reply screen, handover screen) | ⬜ Phase 5

## Manual smoke test of Phase 1 (needs Supabase project)

1. Sign up, confirm email, land on onboarding.
2. Finish onboarding, land on Overview with zero counts.
3. Sign out, sign in, use forgot-password.
4. Visit `/dashboard` signed out: redirected to login.

## Knowledge Centre and conversation quality

| Check | Status | Where |
|---|---|---|
| 1. Lash extension prices listed (all relevant, only those) | ✅ | tests/integration/acceptance |
| 2. Follow-up "What about infills?" understood from context; "Do you offer that?" and "How much are those?" resolved | ✅ | same |
| 3. Opening hours | ✅ | same |
| 4. Walk-ins | ✅ | same |
| 5. Different wording from the FAQ ("turn up without booking", "drop in") and service synonyms ("refills", "top up") | ✅ | same |
| 6. Unanswered question: honest answer, next step, follow-up requested, AI not paused, never invents | ✅ | same |
| 7. Human request hands over and pauses; model not called | ✅ | same |
| 8. Complaint hands over and pauses; nothing sent automatically afterwards | ✅ | same |
| 9-10. Price changed, still old price until published, new price in a new conversation after publish | ✅ | same |
| 11. One salon cannot read or influence another's knowledge (AI answers, model input, RLS, publish) | ✅ | same, tests/db/knowledge |
| Refund policy question answered; refund request handed over | ✅ | acceptance, ai-safety |
| Unpublished services, FAQs, edits and notes invisible to customers | ✅ | acceptance, tests/unit/receptionist-store (production loader, mutation-checked) |
| Publish is atomic: one invalid draft aborts everything | ✅ | tests/db/knowledge |
| Browser sessions cannot write live columns or `status` | ✅ | tests/db/knowledge, rls |
| Owners/admins only for publish, discard, edit, test; staff read-only | ✅ | tests/db/knowledge, tests/api/knowledge-routes |
| Test interface saves nothing, shows used knowledge and escalation, previews drafts only on request | ✅ | tests/unit/knowledge-centre |
| Name kept across requests; same question never asked twice | ✅ | acceptance |
| Knowledge Centre screens in a browser | 🧪 not seen yet | needs migration 9 applied |
| Migration 9 on the real Supabase project | 🧪 not applied | |
| Real OpenAI with prompt v2 | 🧪 not run | |
