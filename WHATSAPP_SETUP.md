# WhatsApp Setup

ClinicMate uses only the official **WhatsApp Business Platform Cloud API**. No WhatsApp Web automation, no QR codes.

## What is verified and what is not

| Part | Status |
|---|---|
| Signature check, verify-token handshake, payload parsing, dedupe, routing to the right salon, retries, 24-hour window, opt-out and pause rules | **Automated tests pass** (fixtures follow Meta's documented payload shapes) |
| Same code over real HTTP with a signed simulated webhook, against a real Supabase project | **Verified** for signature rejection, verify-token handshake, service-role access and cron auth |
| Full receive path writing messages to a real database | **Not yet run on real Supabase.** Needs migration 5 applied and a connected salon |
| Anything involving **Meta itself** (real inbound messages, real sends, delivery receipts, credential check) | **Not verified. No Meta credentials have been used.** `WHATSAPP_MODE=mock` simulates sends |

Details of Meta's console change often. Treat button names below as approximate.

## Modes

`WHATSAPP_MODE` in `.env.local` / Vercel:

- `mock` (default): nothing is sent to Meta. A "sent" message gets an id starting `wamid.MOCK.` and the reply API reports `simulated: true`. Connecting a number in mock mode saves it as **pending**, never "connected".
- `live`: real calls to `graph.facebook.com`. Credentials are checked with Meta when you connect a number; it is marked **connected** only if Meta accepts them.

## Try the receive path locally without Meta (simulation)

1. Apply migrations 4 and 5 in Supabase (SQL Editor), complete onboarding in the app.
2. Connect a number in mock mode, using any digits for the phone number id and any 20+ character token:
   ```
   POST /api/onboarding/whatsapp   (signed in as owner)
   { "phoneNumberId": "123456789012345", "accessToken": "<any 20+ characters in mock mode>" }
   ```
3. Send a signed fake inbound message:
   ```
   node --env-file=.env.local scripts/simulate-whatsapp.mjs --phone-number-id 123456789012345 --text "Hi, how much is a manicure?"
   ```
   The script is labelled `[SIMULATED]`. Re-running with the same `--id <wamid>` tests duplicate handling; `--bad-signature` tests rejection.
4. The conversation and message are now in the database. Phase 3 will make the AI answer.
5. Reply as staff (signed in): `POST /api/conversations/<id>/reply` with `{ "body": "..." }`. In mock mode the response says `"simulated": true`.

## Development with Meta's test number (verifies the real integration)

1. Create a Meta developer account (developers.facebook.com) and a **Business** type app. Add the **WhatsApp** product. Meta provisions a test number.
2. From WhatsApp → API Setup note the **Phone number ID** and **WhatsApp Business Account ID**. Add your own phone as an allowed recipient and verify it.
3. Copy the temporary access token (about 24 hours). Copy the **App Secret** from App → Settings → Basic.
4. Put in `.env.local`: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` (any random string you choose), and set `WHATSAPP_MODE=live`.
5. Make your server reachable over HTTPS (a tunnel such as cloudflared or ngrok, or a Vercel preview URL).
6. In Meta → WhatsApp → Configuration set callback URL `https://<host>/api/webhooks/whatsapp` and the same verify token. Meta calls `GET` on it; it must answer. Subscribe to the **messages** field.
7. Connect the number in ClinicMate (`POST /api/onboarding/whatsapp`, as owner). Live mode checks the credentials with Meta first.
8. Message the test number from your phone. The conversation should appear in the database. Reply via the reply endpoint; the message should arrive on your phone, and delivery receipts update its status.

Until you have done steps 1-8, treat the real WhatsApp path as untested.

## Going live with a real salon number

1. Create or use a Meta Business Portfolio and complete **business verification** (can take days).
2. Add the salon's phone number to the WhatsApp Business Account. A number registered in the consumer WhatsApp or WhatsApp Business app must be migrated, which signs that phone out of the app. Plan this with the salon.
3. Create a **System User** in Business Settings, give it access to the app and the WhatsApp account, and generate a **permanent token** with `whatsapp_business_messaging` and `whatsapp_business_management`. Use this, not the 24-hour token.
4. Add a payment method to the WhatsApp Business Account (Meta bills per message category).
5. Complete display-name approval.
6. Point the webhook at the production URL and reconnect the number in ClinicMate.

## Rules ClinicMate enforces

- **24-hour window.** Free-form replies are allowed only within 24 hours of the customer's last message. The reply API returns `409 window_closed` before queueing, and the delivery step re-checks. Outside the window only approved templates work; template sending is not in the MVP.
- **Opt-out.** Opted-out customers get no automatic or manual messages. (Detecting a customer's "STOP" message automatically is built in Phase 6; the database flag and the send-time checks already exist.)
- **Pause and AI off.** Paused conversations, or salons with AI switched off, get no automatic reply.
- **One reply per message.** A unique database rule stops a retried job from answering the same message twice.
- **Unknown numbers.** A correctly signed event for a number not connected to any salon is acknowledged and discarded.

## Retries and failure behaviour

| Situation | What happens |
|---|---|
| Storage failure while receiving | Webhook answers 500, Meta redelivers; duplicates are ignored |
| Meta rate limit, 5xx, network error on send | Retry after 30s, 1m, 2m, 4m, 8m (max 5 attempts), then the message is marked failed with the reason |
| Window closed, invalid recipient, expired token | Not retried; message marked failed with a clear reason |
| Process dies mid-send | Cron picks the job up again. Known limit: WhatsApp has no idempotency key, so in the rare case Meta accepted the message but we crashed before saving its id, the retry could send a second copy |

Cron schedules in `vercel.json` are daily (Vercel's free Hobby plan only allows daily). Normal processing runs immediately after each webhook, so cron is only the safety net. For faster retries, use Vercel Pro (per-minute cron) or a free external pinger calling `/api/cron/jobs` with `Authorization: Bearer $CRON_SECRET`.

## Environment variables

`WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_VERSION`, `WHATSAPP_TOKEN_ENCRYPTION_KEY`, `WHATSAPP_MODE`, `CRON_SECRET`. See `.env.example`.
