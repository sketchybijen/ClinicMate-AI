# WhatsApp Setup

> **Status: written ahead of Phase 2.** The integration code is not built yet, and none of the steps below has been exercised against Meta by me. Meta's console changes often; treat button names as approximate and check Meta's current documentation.

ClinicMate uses only the official **WhatsApp Business Platform Cloud API**. No WhatsApp Web automation, no QR codes.

## Development: Meta's test number

1. Create a Meta developer account at developers.facebook.com and a **Business** type app.
2. Add the **WhatsApp** product. Meta provisions a test WhatsApp Business Account and a test phone number.
3. In WhatsApp → API Setup, note the **Phone number ID** and the **WhatsApp Business Account ID**, and add up to five recipient phone numbers (your own) and verify them.
4. Copy the temporary access token (it expires in about 24 hours; fine for first tests).
5. From Meta App → Settings → Basic, copy the **App Secret** into `WHATSAPP_APP_SECRET`.
6. Choose a random string for `WHATSAPP_VERIFY_TOKEN`.
7. Expose your local server over HTTPS (for example a tunnel such as `cloudflared` or `ngrok`) or use your Vercel preview URL.
8. In WhatsApp → Configuration, set the callback URL to `https://<host>/api/webhooks/whatsapp` and the verify token to the same string, then subscribe to the **messages** field.
9. Connect the test number to a salon from the ClinicMate dashboard (Phase 2 adds `POST /api/onboarding/whatsapp`): enter the phone number ID, WABA ID and token. The token is encrypted before storage.
10. Message the test number from a verified phone. You should see the conversation appear and, once Phase 3 lands, an AI reply.

## Going live with a real salon number

1. Create or use a Meta Business Portfolio and complete **business verification** (can take days).
2. Add the salon's phone number to the WhatsApp Business Account. The number must not be registered in the consumer WhatsApp app (or the Business App) at the same time; it can be migrated, which signs that phone out of the app. Plan this with the salon.
3. Create a **System User** in Business Settings, give it access to the app and WhatsApp account, and generate a **permanent token** with `whatsapp_business_messaging` and `whatsapp_business_management`. Use this in ClinicMate, not the 24-hour token.
4. Add a payment method to the WhatsApp Business Account (Meta charges per conversation/message category).
5. Set the display name and complete display-name approval.
6. Re-run the webhook configuration against the production URL.

## Messaging rules ClinicMate follows

- Free-form replies are allowed only within **24 hours of the customer's last message** (the customer-service window). ClinicMate records `last_inbound_at` per conversation and will refuse free-form sends outside it, telling staff why.
- Outside the window only pre-approved **message templates** can be sent. Template sending is out of scope for the MVP unless you decide otherwise.
- If a customer sends STOP (or similar), ClinicMate marks them opted out and sends nothing further automatically (Phase 6).

## Environment variables

`WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_VERSION`, `WHATSAPP_TOKEN_ENCRYPTION_KEY`, `WHATSAPP_MODE` (`mock` or `live`). See `.env.example`.

## What is simulated vs verified

Today: nothing is verified against Meta. In `WHATSAPP_MODE=mock`, outgoing messages will be logged and recorded as sent-in-mock, and the UI will say so.
