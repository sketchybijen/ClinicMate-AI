# API Documentation

All JSON endpoints return one of:

```json
{ "data": { } }
{ "error": { "code": "validation_error", "message": "Invalid input", "details": [{ "path": "name", "message": "..." }] } }
```

Status codes: 200/201 success, 400 malformed request, 401 not signed in, 403 no access or wrong role, 404 not found, 409 conflict, 422 validation failed, 429 rate limited, 500 unexpected (details are logged, never returned).

Authentication is the Supabase session cookie. The salon is always derived from the signed-in user's membership. **Do not send `salon_id`; it is ignored.**

## Implemented (Phase 1)

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | none | `{status, checks:{database}, time}`. 503 when the database is unreachable. |
| POST | `/api/onboarding/salon` | signed in | Body: `name`, `category` (nails, lashes_brows, hair, beauty, other), `ownerName`, `addressLine1`, `city`, `postcode` (valid UK postcode; also checked to exist via postcodes.io), optional `addressLine2`, `phone` (UK landline or mobile, any common format, stored as +44...), `openingHours`. Returns `201 {salonId}`. 409 if the user already has a salon. |
| GET | `/api/dashboard/summary` | member | Counts, AI status, WhatsApp status, 5 recent conversations. |
| GET | `/api/settings` | member | Salon profile, settings, WhatsApp connection status (never the token). |
| PATCH | `/api/settings` | owner/admin | Body `{ salon?: {...}, settings?: {...} }`, each a partial update. |

Opening hours format: `{ "mon": {"open":"09:00","close":"17:30"}, "sun": {"closed": true} }`.

## Planned

| Phase | Endpoints |
|---|---|
| 2 | `GET/POST /api/webhooks/whatsapp`, `POST /api/onboarding/whatsapp`, cron worker route |
| 4 | `GET /api/appointment-requests`, `PATCH /api/appointment-requests/[id]`, `GET /api/handoffs`, `PATCH /api/handoffs/[id]` |
| 5 | `GET /api/conversations`, `GET /api/conversations/[id]`, `POST .../reply`, `POST .../pause`, `POST .../resume` |
| 6 | `GET/POST /api/services`, `PATCH/DELETE /api/services/[id]`, `GET/POST /api/faqs`, `PATCH/DELETE /api/faqs/[id]` |

## UK address and phone rules

- Postcodes are format-checked (Royal Mail pattern), normalised to `SW1A 1AA`, then confirmed to exist with postcodes.io. Only the postcode is sent. If that service is down the postcode is accepted (fails open). Street and building are **not** verified; that needs a paid lookup (getAddress.io, Ideal Postcodes).
- Phone numbers must be valid UK landline or mobile numbers. Premium-rate, non-UK, Jersey/Guernsey/Isle of Man numbers are rejected. Stored as E.164.
- Customer WhatsApp numbers are supplied by Meta and are not restricted to the UK.
- Errors come back as 422 with `details: [{ path: "postcode" | "phone", message }]`.
