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
| PATCH | `/api/settings` | owner/admin | Body `{ salon?: {...}, settings?: {...} }`, each a partial update. |

| GET | `/api/webhooks/whatsapp` | verify token | Meta's webhook handshake. Echoes `hub.challenge` only when `hub.verify_token` matches. |
| POST | `/api/webhooks/whatsapp` | `X-Hub-Signature-256` | Incoming messages and delivery receipts. 401 bad signature, 400 not JSON, 413 over 1 MB, 500 if storage fails (Meta then retries), otherwise 200 `{received, messages, statuses, duplicates}`. Processing continues after the response. |
| POST | `/api/onboarding/whatsapp` | owner/admin | Body `phoneNumberId`, `accessToken`, optional `wabaId`. Encrypts and stores the token (never returned). Live mode verifies with Meta and returns `status: connected`; mock mode returns `status: pending, verified: false`. 409 if the number belongs to another salon. |
| POST | `/api/conversations/[id]/reply` | member | Body `{ body }` (max 4096). 409 `window_closed` / `opted_out`, 404 if not in your salon. Returns `{messageId, status, error, simulated}`; `status` may be `queued` (retry pending) or `failed` with a reason. |
| GET | `/api/cron/jobs` | `Bearer CRON_SECRET` | Runs due and retryable background jobs. |
| GET | `/api/cron/purge` | `Bearer CRON_SECRET` | Data-retention sweep. |

Opening hours format: `{ "mon": {"open":"09:00","close":"17:30"}, "sun": {"closed": true} }`.

## Planned

| Phase | Endpoints |
|---|---|
| 4 | `GET /api/appointment-requests`, `PATCH /api/appointment-requests/[id]`, `GET /api/handoffs`, `PATCH /api/handoffs/[id]` |
| 5 | `GET /api/conversations`, `GET /api/conversations/[id]`, `POST .../pause`, `POST .../resume` (the reply endpoint is already built) |
| 6 | `GET/POST /api/services`, `PATCH/DELETE /api/services/[id]`, `GET/POST /api/faqs`, `PATCH/DELETE /api/faqs/[id]` |

## UK address and phone rules

- Postcodes are format-checked (Royal Mail pattern), normalised to `SW1A 1AA`, then confirmed to exist with postcodes.io. Only the postcode is sent. If that service is down the postcode is accepted (fails open). Street and building are **not** verified; that needs a paid lookup (getAddress.io, Ideal Postcodes).
- Phone numbers must be valid UK landline or mobile numbers. Premium-rate, non-UK, Jersey/Guernsey/Isle of Man numbers are rejected. Stored as E.164.
- Customer WhatsApp numbers are supplied by Meta and are not restricted to the UK.
- Errors come back as 422 with `details: [{ path: "postcode" | "phone", message }]`.
