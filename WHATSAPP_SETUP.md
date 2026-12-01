# WhatsApp Setup

ClinicMate uses only the official **WhatsApp Business Platform Cloud API**. No WhatsApp Web automation, no QR codes.

## What is verified and what is not

| Part | Status |
|---|---|
| Signature check, verify-token handshake, payload parsing, dedupe, routing to the right practice, retries, 24-hour window, opt-out and pause rules | **Automated tests pass** (fixtures follow Meta's documented payload shapes) |
| Same code over real HTTP with a signed simulated webhook, against a real Supabase project | **Verified** for signature rejection, verify-token handshake, service-role access and cron auth |
| Full receive path writing messages to a real database | **Verified** with a signed simulated webhook against your real Supabase project (message stored, customer and conversation created). The AI reply path needs migrations 7 and 8 applied |
| Anything involving **Meta itself** (real inbound messages, real sends, delivery receipts, credential check) | **Not verified. No Meta credentials have been used.** `WHATSAPP_MODE=mock` simulates sends |

Details of Meta's console change often. Treat button names below as approximate.

## Modes

`WHATSAPP_MODE` in `.env.local` / Vercel:

- `mock` (default): nothing is sent to Meta (the `mockWhatsAppProvider`; `live` uses `liveWhatsAppProvider`. Both implement the same interface, so switching is configuration only). A "sent" message gets an id starting `wamid.MOCK.` and the reply API reports `simulated: true`. Connecting a number in mock mode saves it as **pending**, never "connected".
- `live`: real calls to `graph.facebook.com`. Credentials are checked with Meta when you connect a number; it is marked **connected** only if Meta accepts them.

## Try everything locally without Meta (the simulator)

Requires migrations 1-8 applied in Supabase (see BUILD_PLAN.md), `WHATSAPP_MODE=mock`, and `WHATSAPP_APP_SECRET` and `WHATSAPP_TOKEN_ENCRYPTION_KEY` set. `npm run check:env` tells you what is missing.

1. Run `npm run dev`, sign in as the owner, finish onboarding. Your practice needs services and FAQs for the receptionist to answer from. There is no screen for them yet, so the Simulator offers a **Load sample practice information** button (sample services, FAQs, policies and opening hours). It only loads into a practice that has none, and never overwrites real information. Edit or delete the rows in Supabase's table editor.
2. Open **Simulator** in the sidebar. It appears only in mock mode.
3. Chat as a test customer, or use the scenario buttons: price and FAQ questions, booking, complaint, refund, allergy, "speak to a person", cancel. The side panel shows the AI state, handovers and appointment requests.
4. Each message goes through a correctly signed fake webhook into the real webhook code, then the job queue, the AI, and the saved reply. The reply is "sent" only to a mock WhatsApp provider and is labelled simulated.
5. If something fails in the background, the simulator tells you which step and the likely cause instead of staying silent.

The simulator can only use the reserved test numbers 447700900000 to 447700900999 and answers 404 in live mode. `scripts/simulate-whatsapp.mjs` is the command-line equivalent for the receive step alone.

## Two separate setups

WhatsApp needs two different pieces of work, and they are easy to confuse.

| | Who does it | How often | What it produces |
|---|---|---|---|
| **A. The platform setup** | You, the developer | **Once, ever** | One Meta app, one webhook, one set of server environment variables. Every clinic rides on it |
| **B. The clinic setup** | Each practice owner, with you | Once per clinic | That clinic's WhatsApp Business Account and phone number, connected to your app and saved encrypted against their practice row |

Part A is below. Part B is "Going live with a real practice number" further down, and from the practice's
side it is the one-click Embedded Signup button (or the manual form) in ClinicMate Settings.

Nothing in part A involves a patient or a clinic's data, so you can do all of it now.

---

## Part A: the one-time platform setup

Work through this in order. Steps 1-5 are yours to do in Meta's console; step 6 is this repository;
steps 7-8 are Meta's review queue and can take days to weeks, so start them early.

**1. Meta developer account and Business Portfolio**
- Create a developer account at developers.facebook.com.
- Create (or reuse) a **Meta Business Portfolio** for your own company — yours, not a clinic's.
- Start **business verification** on that portfolio now. It needs company documents and is the
  slowest part of the whole process. Nothing below ships to a real clinic without it.

**2. Create the app**
- App type **Business**, owned by your portfolio.
- Add the **WhatsApp** product. Meta gives you a free test number and a temporary token: that is
  what you will develop against.
- Add **Facebook Login for Business** as a product too — Embedded Signup is built on it.

**3. Note the app-level credentials**
- App ID (public, goes in the browser) and **App Secret** (App → Settings → Basic).
- The App Secret is what verifies every webhook signature. It is the single most important secret
  here: anyone holding it can forge inbound patient messages into your system.

**4. Configure the one app-level webhook**
- Callback URL `https://<your-domain>/api/webhooks/whatsapp`, verify token = your
  `WHATSAPP_VERIFY_TOKEN`. Meta calls `GET` on it immediately and the app must already be running.
- Subscribe to the **messages** field (this covers inbound messages and delivery statuses).
- This webhook is configured **once**. Every clinic's messages arrive here and are routed to the
  right practice by phone number id, so there is nothing per-clinic to configure later.
- For local work, expose the dev server over HTTPS with a tunnel (`cloudflared tunnel --url
  http://localhost:3000` or `ngrok http 3000`) and use that host. For production use the Vercel URL.

**5. Tech Provider, then the one-click configuration**

Meta's Embedded Signup documentation is explicit that you **must already be a Solution Partner or
Tech Provider** before you start. Until then the Facebook Login for Business configuration screen
offers only the **General** login variation; **WhatsApp Embedded Signup** does not appear. There is
no way around this and no setting to toggle: the order is business verification, then Tech Provider,
then the configuration.

- Register as a **Tech Provider** and accept the terms. Create a **solution** and note its
  **Solution ID** once it is Active.
- Subscribe your app to the **account_update** webhook (Meta lists this as a prerequisite).
- In App Dashboard → **Facebook Login for Business** → **Configurations**, either use
  **Create from template** → *WhatsApp Embedded Signup Configuration With 60 Expiration Token*, or
  **Create configuration** and select the **WhatsApp Embedded Signup** login variation. Copy the
  **Configuration ID**.
- Selecting the products on that screen is what puts the configuration on **v4**. Versions 2 and 3
  were retired on **15 October 2026**, so a configuration made before v4 must be recreated.
- In Client OAuth settings turn on: Client OAuth login, Web OAuth login, Enforce HTTPS, Embedded
  Browser OAuth Login, Strict Mode for redirect URIs, and Login with the JavaScript SDK. Add your
  domain (and your tunnel host while developing) to **Allowed Domains** and **Valid OAuth Redirect
  URIs**. The pop-up returns nothing if the page's domain is not listed.
- Advanced access is needed for every permission the flow selects (see step 7).
- Without any of this the clinic setup still works through the manual form: the owner pastes a phone
  number id, WABA id and token. One-click is a nicety, not a dependency.

**6. Server environment variables** (`.env.local` locally, Vercel for production)

| Variable | Where it comes from |
|---|---|
| `WHATSAPP_APP_SECRET` | App → Settings → Basic |
| `WHATSAPP_VERIFY_TOKEN` | Any random string you choose; paste the same one into Meta |
| `WHATSAPP_TOKEN_ENCRYPTION_KEY` | Generated locally. **Back it up** — losing it means every clinic reconnects |
| `WHATSAPP_GRAPH_VERSION` | Optional; defaults to `v27.0`, the version Meta's Embedded Signup docs specify |
| `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_CONFIG_ID`, `NEXT_PUBLIC_META_SOLUTION_ID` | Steps 3 and 5. All three needed for the one-click button to appear |
| `WHATSAPP_MODE` | `mock` until the above is real, then `live` |

Run `npm run check:env` to see what is still missing. It prints names only, never values.

**7. App Review: advanced access**
- Request advanced access for `whatsapp_business_management` and `whatsapp_business_messaging`,
  and accept the Tech Provider terms. Until this is granted, only people with a role on your app
  can complete Embedded Signup, which is fine for your own testing.

**8. Before the first paying clinic**
- Add a payment method to the WhatsApp Business Account (Meta bills per conversation category).
- Decide whether you need approved message **templates**. ClinicMate sends none today, so no
  clinic can open a conversation outside the 24-hour window.

### What you can verify today, without waiting for Meta

- Everything in mock mode, through the Simulator (next section).
- With just steps 1-4 and the test number, the whole real round trip: inbound message from your own
  phone, AI reply, delivery receipts. That exercises the webhook, signature check, routing, the job
  queue and sending against real Meta. It does not exercise Embedded Signup.

---

## Development with Meta's test number (verifies the real integration)

1. Create a Meta developer account (developers.facebook.com) and a **Business** type app. Add the **WhatsApp** product. Meta provisions a test number.
2. From WhatsApp → API Setup note the **Phone number ID** and **WhatsApp Business Account ID**. Add your own phone as an allowed recipient and verify it.
3. Copy the temporary access token (about 24 hours). Copy the **App Secret** from App → Settings → Basic.
4. Put in `.env.local`: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (any random string you choose), and set `WHATSAPP_MODE=live`.
5. Make your server reachable over HTTPS (a tunnel such as cloudflared or ngrok, or a Vercel preview URL).
6. In Meta → WhatsApp → Configuration set callback URL `https://<host>/api/webhooks/whatsapp` and the same verify token. Meta calls `GET` on it; it must answer. Subscribe to the **messages** field.
7. Connect the number from **Settings** in ClinicMate (owner or admin). Live mode checks the credentials with Meta first and only then shows "Connected". The Settings page also shows the callback URL to paste into Meta.
8. Message the test number from your phone. The conversation should appear in the database. Reply via the reply endpoint; the message should arrive on your phone, and delivery receipts update its status.

Until you have done steps 1-8, treat the real WhatsApp path as untested.

## Remaining steps to connect a real WhatsApp number

Nothing below has been done; each needs something only you can supply.

1. **Get Meta Developer access** (your pending step). Create the app and add the WhatsApp product.
2. **Collect credentials** from Meta: Phone number ID, WhatsApp Business Account ID, access token (temporary for the test number, permanent system-user token for a real practice), and the App Secret.
3. **Set server variables** (`.env.local` locally; Vercel for production): `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (any random string, already generated locally), `WHATSAPP_TOKEN_ENCRYPTION_KEY` (already generated locally; keep a backup), `CRON_SECRET`, then `WHATSAPP_MODE=live`.
4. **Expose the app over HTTPS** (a tunnel for local testing, or deploy to Vercel).
5. **Point Meta's webhook** at `https://<host>/api/webhooks/whatsapp` with your verify token; subscribe to `messages`.
6. **Connect the number** from Settings (owner or admin). Live mode verifies it with Meta before showing "Connected".
7. **Test both directions** with your own phone against Meta's test number: inbound message, AI reply, delivery receipts.
8. **For the AI**: set `OPENAI_API_KEY` and `AI_MODE=live`, confirm `OPENAI_MODEL`, and re-run the simulator scenarios with the real model. Do this before real customers.
9. **For a real practice**: business verification, permanent token, number migration or registration, display name approval, payment method (see below).
10. **Tell customers** how their messages are handled (privacy notice) and sign OpenAI's data processing terms.
11. **Optional one-click connect**: the Tech Provider steps in the next section.


## One-click connect for practice owners (Meta Embedded Signup)

Instead of copying IDs and tokens, an owner clicks **Connect WhatsApp with Facebook** in Settings, completes a Meta pop-up, and ClinicMate does the rest: exchanges the one-time code for a token, checks the number belongs to them, subscribes your app to their WhatsApp account so messages reach your webhook, registers the number, and saves everything encrypted. The manual form stays available under "Enter details manually instead".

**Status: built and unit-tested against a FAKED Meta only. Never run against real Meta.** Meta's current steps and names may differ from the list below, so check Meta's Embedded Signup documentation.

What you must set up on Meta's side (this is the long part, usually days to weeks):
1. A Meta app of type Business with the **WhatsApp** product and **Facebook Login for Business** added.
2. Become a **Tech Provider**: complete business verification, request advanced access for `whatsapp_business_management` and `whatsapp_business_messaging` through app review, and accept the Tech Provider terms.
3. Create an **Embedded Signup configuration** (in Facebook Login for Business) and note its **Configuration ID**, and a Tech Provider **solution** and note its **Solution ID**. ClinicMate sends the solution id to Meta's pop-up as `setup.solutionID` when `NEXT_PUBLIC_META_SOLUTION_ID` is set. Meta's own v4 example shows an empty `setup`, while partner documentation describes the solution id, so leave the variable blank unless your solution needs it.
4. Add your site's domain to the app's allowed domains and enable JavaScript SDK login for it.
5. Configure the app-level webhook once: callback `https://<your-domain>/api/webhooks/whatsapp`, your verify token, field `messages`. Every connected practice's messages arrive on this one webhook and are routed by phone number id.
6. In your server settings set `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_CONFIG_ID`, `NEXT_PUBLIC_META_SOLUTION_ID`, `WHATSAPP_APP_SECRET` (same app's secret) and `WHATSAPP_MODE=live`. The button appears when the app id, configuration id and app secret are present and the mode is live.

Database: run migration 6 (`20261127000006_embedded_signup.sql`) before using it. It adds an encrypted storage column for the registration PIN ClinicMate sets when registering a number (Meta needs it again if the number is ever re-registered) and a column recording how each number was connected.

Security notes: the phone number id and account id come from the browser and are not trusted. The server proves the token from the code can read that number before saving anything, so a user cannot claim a number their Facebook login cannot reach. A number can belong to one practice only.

Version: the pop-up is launched with Embedded Signup **v4** parameters (`config_id`, `response_type: "code"`, `override_default_response_type`, `extras.setup`). The retired v2/v3 fields `featureType` and `sessionInfoVersion` are no longer sent. The exchangeable code expires **5 minutes** after the pop-up returns it. Only the Cloud API `FINISH` event is acted on; `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` is a different product and is ignored.

Open questions to confirm with real Meta: whether registration with a PIN is needed or accepted for every number type (a failure there is recorded as a note and does not block the connection), and exactly which pop-up events your configuration emits.

## Going live with a real practice number

1. Create or use a Meta Business Portfolio and complete **business verification** (can take days).
2. Add the practice's phone number to the WhatsApp Business Account. A number registered in the consumer WhatsApp or WhatsApp Business app must be migrated, which signs that phone out of the app. Plan this with the practice.
3. Create a **System User** in Business Settings, give it access to the app and the WhatsApp account, and generate a **permanent token** with `whatsapp_business_messaging` and `whatsapp_business_management`. Use this, not the 24-hour token.
4. Add a payment method to the WhatsApp Business Account (Meta bills per message category).
5. Complete display-name approval.
6. Point the webhook at the production URL and reconnect the number in ClinicMate.

## Rules ClinicMate enforces

- **24-hour window.** Free-form replies are allowed only within 24 hours of the customer's last message. The reply API returns `409 window_closed` before queueing, and the delivery step re-checks. Outside the window only approved templates work; template sending is not in the MVP.
- **Opt-out.** Opted-out customers get no automatic or manual messages. (Detecting a customer's "STOP" message automatically is built in Phase 6; the database flag and the send-time checks already exist.)
- **Pause and AI off.** Paused conversations, or practices with AI switched off, get no automatic reply.
- **One reply per message.** A unique database rule stops a retried job from answering the same message twice.
- **Unknown numbers.** A correctly signed event for a number not connected to any practice is acknowledged and discarded.

## Retries and failure behaviour

| Situation | What happens |
|---|---|
| Storage failure while receiving | Webhook answers 500, Meta redelivers; duplicates are ignored |
| Meta rate limit, 5xx, network error on send | Retry after 30s, 1m, 2m, 4m, 8m (max 5 attempts), then the message is marked failed with the reason |
| Window closed, invalid recipient, expired token | Not retried; message marked failed with a clear reason |
| Process dies mid-send | Cron picks the job up again. Known limit: WhatsApp has no idempotency key, so in the rare case Meta accepted the message but we crashed before saving its id, the retry could send a second copy |

Cron schedules in `vercel.json` are daily (Vercel's free Hobby plan only allows daily). Normal processing runs immediately after each webhook, so cron is only the safety net. For faster retries, use Vercel Pro (per-minute cron) or a free external pinger calling `/api/cron/jobs` with `Authorization: Bearer $CRON_SECRET`.

## Environment variables

`WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_VERSION`, `WHATSAPP_TOKEN_ENCRYPTION_KEY`, `WHATSAPP_MODE`, `CRON_SECRET`, and for one-click connect `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_CONFIG_ID`, `NEXT_PUBLIC_META_SOLUTION_ID`. See `.env.example`.
