# API Documentation

All JSON endpoints return one of:

```json
{ "data": { } }
{ "error": { "code": "validation_error", "message": "Invalid input", "details": [{ "path": "name", "message": "..." }] } }
```

Status codes: 200/201 success, 400 malformed request, 401 not signed in, 403 no access or wrong role, 404 not found, 409 conflict, 422 validation failed, 429 rate limited, 500 unexpected (details are logged, never returned).

Authentication is the Supabase session cookie. The salon is always derived from the signed-in user's membership. **Do not send `salon_id`; it is ignored.**

## Implemented (Phases 1-2)

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | none | `{status, checks:{database}, time}`. 503 when the database is unreachable. |
| POST | `/api/onboarding/salon` | signed in | Body: `name`, `category` (nails, lashes_brows, hair, beauty, other), `ownerName`, `addressLine1`, `city`, `postcode` (valid UK postcode; also checked to exist via postcodes.io), optional `addressLine2`, `phone` (UK landline or mobile, any common format, stored as +44...), `openingHours`. Returns `201 {salonId}`. 409 if the user already has a salon. |
| GET | `/api/dashboard/summary` | member | Counts, AI status, WhatsApp status, 5 recent conversations. |
| GET | `/api/settings` | member | Salon profile, settings, WhatsApp connection status (never the token). |
| PATCH | `/api/settings` | owner/admin | Body `{ salon?: {category,timezone,currency}, settings?: {aiEnabled,notificationEmails,notifyOnHandoff,notifyOnAppointmentRequest,dataRetentionDays} }`. **Knowledge fields (business details, policies) are not accepted here; use the Knowledge Centre.** |

| GET | `/api/webhooks/whatsapp` | verify token | Meta's webhook handshake. Echoes `hub.challenge` only when `hub.verify_token` matches. |
| POST | `/api/webhooks/whatsapp` | `X-Hub-Signature-256` | Incoming messages and delivery receipts. 401 bad signature, 400 not JSON, 413 over 1 MB, 500 if storage fails (Meta then retries), otherwise 200 `{received, messages, statuses, duplicates}`. Processing continues after the response. |
| POST | `/api/onboarding/whatsapp` | owner/admin | Body `phoneNumberId`, `accessToken`, optional `wabaId`. Encrypts and stores the token (never returned). Live mode verifies with Meta and returns `status: connected`; mock mode returns `status: pending, verified: false`. 409 if the number belongs to another salon. |
| POST | `/api/onboarding/whatsapp/embedded` | owner/admin | One-click Embedded Signup. Body `code`, `phoneNumberId`, `wabaId` from Meta's pop-up. 400 `embedded_signup_unavailable` unless configured and live; 422 if Meta rejects or the token cannot reach the number; 502 if Meta is unreachable; 409 if the number belongs to another salon. Not verified against real Meta. |
| POST | `/api/conversations/[id]/reply` | member | Body `{ body }` (max 4096). 409 `window_closed` / `opted_out`, 404 if not in your salon. Returns `{messageId, status, error, simulated}`; `status` may be `queued` (retry pending) or `failed` with a reason. |
| POST | `/api/conversations/[id]/pause` | member | Stops the AI answering this conversation (reason "manual"). 404 outside your salon. |
| POST | `/api/conversations/[id]/resume` | member | Hands the conversation back to the AI and resolves any open handover (recording who). Returns `handoffsResolved`. |
| GET/POST/DELETE | `/api/dev/simulator` | owner/admin, **mock mode only** | In-app WhatsApp simulator. 404 in live mode. POST `{text, from?}` sends a signed fake customer message through the real webhook and runs the queue; GET returns the test conversation, handovers and requests; DELETE resets a test customer. Only numbers 447700900000-447700900999 are accepted. POST also returns `warnings` for failed background steps. |
| GET | `/api/cron/jobs` | `Bearer CRON_SECRET` | Runs due and retryable background jobs. |
| GET | `/api/cron/purge` | `Bearer CRON_SECRET` | Data-retention sweep. |

Opening hours format: `{ "mon": {"open":"09:00","close":"17:30"}, "sun": {"closed": true} }`.

## Planned

| Phase | Endpoints |
|---|---|
| 4 | `GET /api/appointment-requests`, `PATCH /api/appointment-requests/[id]`, `GET /api/handoffs`, `PATCH /api/handoffs/[id]` |
| 5 | `GET /api/conversations`, `GET /api/conversations/[id]`, (reply, pause and resume are already built) |

## UK address and phone rules

- Postcodes are format-checked (Royal Mail pattern), normalised to `SW1A 1AA`, then confirmed to exist with postcodes.io. Only the postcode is sent. If that service is down the postcode is accepted (fails open). Street and building are **not** verified; that needs a paid lookup (getAddress.io, Ideal Postcodes).
- Phone numbers must be valid UK landline or mobile numbers. Premium-rate, non-UK, Jersey/Guernsey/Isle of Man numbers are rejected. Stored as E.164.
- Customer WhatsApp numbers are supplied by Meta and are not restricted to the UK.
- Errors come back as 422 with `details: [{ path: "postcode" | "phone", message }]`.

## Knowledge Centre (implemented)

All endpoints use the standard response envelope, the signed-in user's salon (never a client-supplied id), and Row Level Security. Reads: any member. Writes: owner or admin.

| Method | Path | Description |
|---|---|---|
| GET | `/api/knowledge` | The whole Knowledge Centre as it would be if published now (pending edits applied): `business`, `policies`, `services`, `faqs`, `entries`, `publish` (version, last published, last edited, pending counts) and `validation` (`errors`, `warnings`, `canPublish`). Each item has `isNew` and `hasPendingChanges` |
| PATCH | `/api/knowledge/business` | Body `{ business?, policies? }` (partial). `business`: name, addressLine1/2, city, postcode (UK format, checked to exist), phone (UK), email, website, openingHours, parkingDirections. `policies`: cancellationPolicy, depositPolicy, lateArrivalPolicy, refundPolicy, paymentMethods, appointmentPreparation, bookingInstructions, greetingMessage. Saved as a **draft** |
| GET, POST | `/api/services` | List; create (starts as a draft). Fields: name, category, description, priceCents (pence, null = no price listed), priceIsFrom, durationMinutes (5-600), additionalInfo, keywords ("also known as"), isActive, sortOrder |
| PATCH, DELETE | `/api/services/[id]` | PATCH saves to the draft only. DELETE takes effect immediately |
| GET, POST | `/api/faqs`, PATCH/DELETE `/api/faqs/[id]` | Fields: question, answer, keywords, isActive, sortOrder |
| GET, POST | `/api/knowledge/entries`, PATCH/DELETE `/api/knowledge/entries/[id]` | Custom information. Fields: kind (`info`, `promotion`, `instruction`), title, body, keywords, expiresOn (YYYY-MM-DD), isActive, sortOrder |
| POST | `/api/knowledge/publish` | Validates, then publishes every pending change atomically. 409 if nothing is pending; 422 with a list of problems (nothing changes); returns `warnings` |
| POST | `/api/knowledge/discard` | Discards all unpublished changes |
| POST | `/api/knowledge/test` | Test Your AI Receptionist. Body `{ messages: [{role, content}], collected?, preview? }` (last message from the customer). **Saves nothing and sends nothing.** Returns the reply, intent, `usedKnowledge`, `escalation` (would it hand over, why, would it pause the AI), `appointment` (would a pending request be created), what was searched and retrieved, and the engine used. `preview: true` includes unpublished changes. Rate limited to 30 per minute per user (429) |

Errors: 401 not signed in, 403 role cannot do this, 404 not in your salon, 409 nothing to publish, 422 validation (with `details[{path,message}]`), 429 too many test requests.
