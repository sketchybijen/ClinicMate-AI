# API Documentation

All JSON endpoints return one of:

```json
{ "data": { } }
{ "error": { "code": "validation_error", "message": "Invalid input", "details": [{ "path": "name", "message": "..." }] } }
```

Status codes: 200/201 success, 400 malformed request, 401 not signed in, 403 no access or wrong role, 404 not found, 409 conflict, 422 validation failed, 429 rate limited, 500 unexpected (details are logged, never returned).

Authentication is the Supabase session cookie. The organisation, practice, role and location access are always derived server-side from the signed-in user's memberships (under Row Level Security). **Do not send `organisation_id` or `practice_id`; they are ignored.** The optional `cm_practice` cookie (set by `POST /api/session/practice`) only chooses *which of your practices* you are working in, and is ignored unless it names a practice you can reach.

Access is permission-based (see DATABASE_SCHEMA.md): "needs `knowledge.publish`" means a practice manager or organisation owner; "member" means any active member (organisation owner, practice manager, dentist, receptionist, administrative staff).

## Implemented (through Phase 1)

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/health` | none | `{status, checks:{database}, time}`. 503 when the database is unreachable. |
| POST | `/api/onboarding/practice` | signed in | Creates an organisation, its first practice and primary location; the caller becomes organisation owner. Body: `practiceName`, optional `organisationName` (defaults to the practice name), `ownerName`, `addressLine1`, `city`, `postcode` (valid UK postcode; also checked to exist via postcodes.io), optional `addressLine2`, `phone` (UK landline or mobile, any common format, stored as +44...), `openingHours`. Returns `201 {organisationId, practiceId, locationId}`. 409 if the account already belongs to an organisation. |
| POST | `/api/session/practice` | member | Body `{practiceId}`. Chooses the active practice (httpOnly cookie). 403 if the practice is not one the caller can reach. |
| GET | `/api/dashboard/summary` | `conversations.view` | Counts, AI status, WhatsApp status, 5 recent conversations. |
| GET | `/api/settings` | member | Practice (id, organisation, name, timezone, currency), settings, WhatsApp connection status (never the token). |
| PATCH | `/api/settings` | `practice.manage` | Body `{ practice?: {timezone,currency}, settings?: {aiEnabled,notificationEmails,notifyOnHandoff,notifyOnAppointmentRequest,dataRetentionDays} }`. **Knowledge fields (business details, policies) are not accepted here; use the Knowledge Centre.** |

| GET | `/api/webhooks/whatsapp` | verify token | Meta's webhook handshake. Echoes `hub.challenge` only when `hub.verify_token` matches. |
| POST | `/api/webhooks/whatsapp` | `X-Hub-Signature-256` | Incoming messages and delivery receipts. 401 bad signature, 400 not JSON, 413 over 1 MB, 500 if storage fails (Meta then retries), otherwise 200 `{received, messages, statuses, duplicates}`. Processing continues after the response. |
| POST | `/api/onboarding/whatsapp` | `integrations.manage` | Body `phoneNumberId`, `accessToken`, optional `wabaId`. Encrypts and stores the token (never returned). Live mode verifies with Meta and returns `status: connected`; mock mode returns `status: pending, verified: false`. 409 if the number belongs to another practice. |
| POST | `/api/onboarding/whatsapp/embedded` | `integrations.manage` | One-click Embedded Signup. Body `code`, `phoneNumberId`, `wabaId` from Meta's pop-up. 400 `embedded_signup_unavailable` unless configured and live; 422 if Meta rejects or the token cannot reach the number; 502 if Meta is unreachable; 409 if the number belongs to another practice. Not verified against real Meta. |
| POST | `/api/conversations/[id]/reply` | `conversations.reply` | Body `{ body }` (max 4096). 409 `window_closed` / `opted_out`, 404 if not in your practice. Returns `{messageId, status, error, simulated}`; `status` may be `queued` (retry pending) or `failed` with a reason. |
| POST | `/api/conversations/[id]/pause` | `conversations.manage` | Stops the AI answering this conversation (reason "manual"). 404 outside your practice. |
| POST | `/api/conversations/[id]/resume` | `conversations.manage` | Hands the conversation back to the AI and resolves any open handover (recording who). Returns `handoffsResolved`. |
| GET/POST/DELETE | `/api/dev/simulator` | `knowledge.publish`, **mock mode only** | In-app WhatsApp simulator. 404 in live mode. POST `{text, from?}` sends a signed fake customer message through the real webhook and runs the queue; GET returns the test conversation, handovers and requests; DELETE resets a test customer. Only numbers 447700900000-447700900999 are accepted. POST also returns `warnings` for failed background steps. |
| GET | `/api/cron/jobs` | `Bearer CRON_SECRET` | Runs due and retryable background jobs. |
| GET | `/api/cron/purge` | `Bearer CRON_SECRET` | Data-retention sweep. |

Opening hours format: `{ "mon": {"open":"09:00","close":"17:30"}, "sun": {"closed": true} }`.

## Not yet built (planned)

Locations (`GET/POST/PATCH/DELETE /api/locations`), team (`/api/team`, invitations), practices (`POST /api/practices`): the database functions and RLS exist and are tested (`create_practice`, `add_practice_member`, location policies); routes and screens come next.

## Planned by phase

| Phase | Endpoints |
|---|---|
| 4 | `GET /api/appointment-requests`, `PATCH /api/appointment-requests/[id]`, `GET /api/handoffs`, `PATCH /api/handoffs/[id]` |
| 5 | `GET /api/conversations`, `GET /api/conversations/[id]`, (reply, pause and resume are already built) |

## UK address and phone rules

- Postcodes are format-checked (Royal Mail pattern), normalised to `SW1A 1AA`, then confirmed to exist with postcodes.io. Only the postcode is sent. If that service is down the postcode is accepted (fails open). Street and building are **not** verified; that needs a paid lookup (getAddress.io, Ideal Postcodes).
- Phone numbers must be valid UK landline or mobile numbers. Premium-rate, non-UK, Jersey/Guernsey/Isle of Man numbers are rejected. Stored as E.164.
- Patient WhatsApp numbers are supplied by Meta and are not restricted to the UK.
- Errors come back as 422 with `details: [{ path: "postcode" | "phone", message }]`.

## Knowledge Centre (implemented)

All endpoints use the standard response envelope, the signed-in user's practice (never a client-supplied id), and Row Level Security. Reads: `knowledge.view`. Draft edits and delete: `knowledge.edit`. Publish: `knowledge.publish`. (Practice managers and organisation owners hold the edit and publish permissions.)

| Method | Path | Description |
|---|---|---|
| GET | `/api/knowledge` | The whole Knowledge Centre as it would be if published now (pending edits applied): `business`, `policies`, `services`, `faqs`, `entries`, `publish` (version, last published, last edited, pending counts) and `validation` (`errors`, `warnings`, `canPublish`). Each item has `isNew` and `hasPendingChanges` |
| PATCH | `/api/knowledge/business` | Body `{ business?, policies? }` (partial). Business details are published to the practice's **primary location**; `name` to the practice. `business`: name, addressLine1/2, city, postcode (UK format, checked to exist), phone (UK), email, website, openingHours, parkingDirections. `policies`: cancellationPolicy, depositPolicy, lateArrivalPolicy, refundPolicy, paymentMethods, appointmentPreparation, bookingInstructions, greetingMessage. Saved as a **draft** |
| GET, POST | `/api/services` | List; create (starts as a draft). Fields: name, category, description, priceCents (pence, null = no price listed), priceIsFrom, durationMinutes (5-600), additionalInfo, keywords ("also known as"), isActive, sortOrder |
| PATCH, DELETE | `/api/services/[id]` | PATCH saves to the draft only. DELETE takes effect immediately |
| GET, POST | `/api/faqs`, PATCH/DELETE `/api/faqs/[id]` | Fields: question, answer, keywords, isActive, sortOrder |
| GET, POST | `/api/knowledge/entries`, PATCH/DELETE `/api/knowledge/entries/[id]` | Custom information. Fields: kind (`info`, `promotion`, `instruction`), title, body, keywords, expiresOn (YYYY-MM-DD), isActive, sortOrder |
| POST | `/api/knowledge/publish` | Validates, then publishes every pending change atomically. 409 if nothing is pending; 422 with a list of problems (nothing changes); returns `warnings` |
| POST | `/api/knowledge/discard` | Discards all unpublished changes |
| POST | `/api/knowledge/test` | Test Your AI Receptionist. Body `{ messages: [{role, content}], collected?, preview? }` (last message from the patient). **Saves nothing and sends nothing.** Returns the reply, intent, `usedKnowledge`, `escalation` (would it hand over, why, would it pause the AI), `appointment` (would a pending request be created), what was searched and retrieved, and the engine used. `preview: true` includes unpublished changes. Rate limited to 30 per minute per user (429) |

Errors: 401 not signed in, 403 role cannot do this, 404 not in your practice, 409 nothing to publish, 422 validation (with `details[{path,message}]`), 429 too many test requests.

## Patient CRM (Phase 2)

All endpoints use the standard envelope, derive the practice from the signed-in user (never from the request), run under the caller's Row Level Security and are audited where noted. Response shapes are defined in `src/lib/patients/dto.ts`. Practice managers and organisation owners hold every permission below; receptionists, dentists and administrative staff hold `patients.view` and `patients.edit` only (see DATABASE_SCHEMA.md).

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/patients` | `patients.view` | Search. Query: `q` (name, phone in any format, email, date of birth `YYYY-MM-DD`, PMS record number), `status` (enquiry, active, inactive, archived; archived hidden unless asked), `limit` (1-100, default 25), `offset`. Returns `PatientListItem[]` |
| POST | `/api/patients` | `patients.edit` | Add a patient. Body: `firstName`, `lastName` (at least one), `preferredName`, `dateOfBirth`, `mobile`, `phone`, `email`, `status` (enquiry/active, default active), `confirmNotDuplicate`. **Duplicate-aware:** if the practice may already have this person, returns **409 `possible_duplicate`** with `details: MatchCandidateDto[]` and creates nothing; resubmit with `confirmNotDuplicate: true` after a person has checked. `201 {patientId}` |
| GET | `/api/patients/[id]` | `patients.view` | Full profile (`PatientDetail`): contacts, preferences, external ids, effective consent, enquiries with activity, tasks. **Opening a record is written to the audit log; if that fails the request fails.** 404 outside your practice |
| PATCH | `/api/patients/[id]` | `patients.edit` | Edit `firstName`, `lastName`, `preferredName`, `dateOfBirth`, `status`. The WhatsApp number, source and stop flag cannot be changed here. Returns the profile |
| GET | `/api/patients/[id]/timeline` | `patients.view` | Query `limit` (1-100), `offset`. Messages, handovers, appointment requests, enquiries, tasks and consent changes, newest first (what appears is also filtered by RLS) |
| POST | `/api/patients/[id]/contacts` | `patients.edit` | Body `{kind: mobile|phone|email, value, isPrimary?, label?}`. Phones are validated and stored as E.164; the database normalises for matching. 409 duplicate or second primary of a kind; 422 invalid |
| PATCH, DELETE | `/api/patients/[id]/contacts/[contactId]` | `patients.edit` | Change `value`, `isPrimary`, `label`; delete. 404 if not this patient's contact |
| PUT | `/api/patients/[id]/preferences` | `patients.edit` | `preferredChannel` (whatsapp/email/phone/sms), `preferredLanguage`, `preferredLocationId` (must be one of the practice's locations), `contactNotes` (administrative only, max 500). Partial |
| GET | `/api/patients/[id]/consent` | `patients.view` | The **effective** position per purpose and channel (`ConsentDto[]`). A withdrawal of all messages overrides earlier grants |
| POST | `/api/patients/[id]/consent` | `patients.edit` | Append to the consent ledger (never edits history). Body `{purpose, channel, status: granted|withdrawn, source, evidence?}`. **A grant needs a patient-evidence source** (`patient_message`, `signed_form`, `online_form`, `verbal_recorded`, `email_reply`) **and written evidence**; `staff_recorded` can only withdraw; `stop_keyword`/`system` and imported sources are rejected. `all_messages` pairs with channel `all` and sets the stop flag. `201 {consentId}` |
| POST | `/api/patients/[id]/leads` | `patients.edit` | Open an enquiry: `interest`, `source`, `locationId`, `assignedTo` (must have access to the practice, else 422). `201 {leadId}` |
| PATCH | `/api/leads/[id]` | `patients.edit` | `status` (new, contacted, awaiting_patient, booked, lost, closed), `interest`, `assignedTo`, `locationId`. `closed_at` is stamped by the database |
| POST | `/api/leads/[id]/activities` | `patients.edit` | Append `{kind: note|call|message, body}` (administrative notes only: no clinical information). Append-only |
| GET | `/api/patients/[id]/export` | `patients.export` | Subject-access export: everything held about the patient as a JSON download (`Content-Disposition: attachment`, `Cache-Control: no-store`). Logged in the audit log |
| POST | `/api/patients/[id]/erase` | `patients.delete` | Permanent erasure. Body `{reason: patient_request|retention_expired|duplicate|other, confirm: true}` (422 without `confirm: true`). Removes the patient and everything linked, raw webhook payloads and queued jobs; the audit log keeps ids and the reason only |
| GET | `/api/tasks` | `patients.view` | Query `status` (open default, done, cancelled, all), `assignedTo` (`me`, `unassigned` or a user id), `patientId`, `limit` (1-100, default 50), `offset`. High priority first |
| POST | `/api/tasks` | `patients.edit` | `{title, description?, patientId?, leadId?, kind: manual|treatment_follow_up|recall|other, priority, dueAt? (ISO with offset), assignedTo?}`. `201 {taskId}`. Automatic tasks (handovers, appointment requests) are created by the server with dedupe keys |
| PATCH | `/api/tasks/[id]` | `patients.edit` | `title`, `description`, `priority`, `status` (`done` stamps who and when), `dueAt`, `assignedTo` |
| GET | `/api/patient-reviews` | `patients.view` | Pending uncertain matches (`ReviewDto[]`): the incoming record and scored candidates with reasons |
| POST | `/api/patient-reviews/[id]/resolve` | `patients.edit` | `{action: link|create|dismiss, patientId?}`. `link` requires one of the listed candidates and fills blanks only (conflicts are returned, never overwritten). 409 already resolved; 422 not a candidate. Merging two existing patients is not offered |
| GET | `/api/audit-logs` | `audit.view` | Query `entityType`, `entityId`, `action`, `limit`, `offset`. Who did what: field names and ids, never values |
| GET | `/api/team` | `patients.view` | People who can work in this practice (members and organisation owners), for assignee pickers |

Errors specific to the CRM: **409 `possible_duplicate`** (create) with candidate `details`; 409 `conflict` (contact clash, review already resolved); 422 `validation_error` for invalid phone/email/date of birth, an assignee without access to the practice, or a consent grant without evidence.


## Unified inbox (Phase 4)

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/inbox` | `conversations.view` | Conversations, newest first. Query: `channel`, `status` (open default), `assigned` (me, unassigned, uuid), `needsAttention`, `limit`, `offset` |
| GET | `/api/conversations/[id]` | `conversations.view` | Conversation with messages, internal notes, pending assistant suggestion, patient summary and `replyBlockedReason` |
| POST | `/api/conversations/[id]/reply` | `conversations.reply` | Body `{body, templateId?, suggestionId?}`. Sends on the conversation's channel. 409: `opted_out`, `window_closed` (WhatsApp), `email_not_configured`, `email_not_verified`, `no_valid_email`; 422 `marketing_blocked` |
| POST | `/api/conversations/[id]/assign` | `conversations.manage` | `{userId \| null}`. 422 if the person cannot work in the practice |
| POST | `/api/conversations/[id]/notes` | `conversations.reply` | `{body}`: internal, never sent |
| POST | `/api/conversations/[id]/status`, `/read` | `conversations.manage` | Open/close; clear unread |
| POST | `/api/suggestions/[id]/resolve` | `conversations.reply` | `{status: used \| dismissed}` |
| GET, POST | `/api/templates` | view: `conversations.view`; write: `templates.manage` | Message templates (placeholders `{{first_name}}`, `{{full_name}}`, `{{practice_name}}`; unknown ones are refused) |
| PATCH, DELETE | `/api/templates/[id]` | `templates.manage` | |
| GET, PUT | `/api/email-account` | any member / `integrations.manage` | Sending identity. Verification fields are server-owned |
| POST | `/api/email-account/verify` | `integrations.manage` | Asks the email provider whether the domain is verified. 409 `domain_not_verified` |
| POST | `/api/webhooks/email` | Svix signature | Inbound mail and delivery events. Routed **only** by the recipient's inbound token. Not verified against real Resend |

## Automations and marketing (Phase 5)

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/automations` | any member | The three follow-up rules with current settings (defaults when unsaved) |
| PUT | `/api/automations` | `automations.manage` | `{ruleType, enabled, thresholdHours (1-1440), priority, assignedTo}`; unknown fields refused; 422 if the assignee cannot work in the practice |
| POST | `/api/automations/run` | `automations.manage` | "Check now" for the signed-in practice. Returns how many tasks each rule created |
| GET | `/api/cron/automations` | `CRON_SECRET` | Runs every practice (daily) |
| POST | `/api/conversations/[id]/reply` | `conversations.reply` | With a **marketing template**: 422 `marketing_blocked` (no recorded consent / no usable contact), 409 `opted_out` (withdrawn). Allowed sends get a "Reply STOP" line |

## Appointments (Phase 6)

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/appointments` | `appointments.view` | `from`, `to` (ISO, at most 62 days), optional `locationId`, `practitionerId`, `patientId`, `status` |
| POST | `/api/appointments` | `appointments.manage` | `{patientId, locationId, practitionerId?, appointmentType, startsAt, endsAt, notes?, requestId?}`. 409 `double_booked`; 422 foreign patient/practitioner/request; 403 location not allowed. Unknown fields are refused |
| GET, PATCH | `/api/appointments/[id]` | view / manage | PATCH any of location, practitioner, type, times, `status` (scheduled, confirmed, completed, cancelled, no_show), notes, cancelReason. Appointments are never deleted; the patient cannot be changed |
| GET, POST | `/api/practitioners` | view / `practice.manage` | Diaries shown on the calendar |
| PATCH | `/api/practitioners/[id]` | `practice.manage` | Rename, recolour, deactivate |
| GET | `/api/appointment-requests` | `appointments.view` | Pending/contacted requests the assistant collected |
| PATCH | `/api/appointment-requests/[id]` | `appointments.manage` | `{status: CONTACTED \| DECLINED \| CANCELLED}`. Confirming happens only by booking from the request |
| GET | `/api/cron/reminders` | `CRON_SECRET` | Queues due reminders and runs the jobs (daily) |

## Documents (Phase 7a)

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/documents` | `documents.view` | `patientId`, `category`, `scope` (patient, practice, all), `limit`, `offset`. Clinical documents are hidden by the database from anyone without `documents.clinical` |
| POST | `/api/documents/upload-url` | `documents.upload` (+ `documents.clinical` for clinical categories) | `{patientId\|null, category, title, fileName, mimeType, sizeBytes}` -> `{documentId, uploadUrl, token, expiresInSeconds}`. The browser PUTs the file to `uploadUrl`; it never passes through this server. Only PDF, JPEG, PNG, WebP, TIFF, HEIC and plain text, up to 25 MB |
| POST | `/api/documents/[id]/confirm` | `documents.upload` | Checks what really arrived in storage and publishes the document. 422 `upload_incomplete` if the file is not there. Safe to call twice |
| GET | `/api/documents/[id]` | `documents.view` | One document's details |
| GET | `/api/documents/[id]/download` | `documents.view` (+ clinical) | `{url, fileName, expiresInSeconds}` — a link good for one minute. **Recorded in the audit log before the link is made** |
| PATCH | `/api/documents/[id]` | `documents.upload` | `{title?, category?}`. 403 when making something clinical without the permission |
| DELETE | `/api/documents/[id]` | `documents.upload` | `{reason?}`. Soft delete; the file is queued for removal. 403 for someone else's upload unless you are a manager |
| GET | `/api/cron/purge` | `CRON_SECRET` | Now also clears abandoned uploads and removes queued files from the bucket |

## CSV imports and exports (Phase 7b)

| Method | Path | Permission | Description |
|---|---|---|---|
| POST | `/api/imports/preview` | `patients.import` | `{fileName, csv, mapping?, hasHeaderRow?}` -> detected columns, the first rows as read, and every row that cannot be read. **Writes nothing** |
| POST | `/api/imports` | `patients.import` | Stages the readable rows and starts the background job. Returns the run, how many were staged and which rows were skipped (with reasons). 422: `invalid_csv`, `too_many_rows`, `no_columns_mapped`, `nothing_to_import` |
| GET | `/api/imports` | `patients.import` | Recent imports and how they went |
| GET | `/api/imports/[id]` | `patients.import` | Progress: processed, created, linked, needing review, failed, and error rows |
| GET | `/api/patients/export` | `patients.export` | `status`, `limit`. A CSV download of the patient list with primary contact details. Recorded in the audit log **before** the file is handed over; cells that a spreadsheet would treat as a formula are written as text |

Columns are matched from the heading row (first name, surname, DOB, mobile, phone, email, patient reference, with the usual aliases) and can be overridden per field. Dates are read as ISO, UK order (05/06/1990 is 5 June) or written months; anything unreadable is reported by row number rather than guessed.

## Integrations (Phase 7c)

| Method | Path | Permission | Description |
|---|---|---|---|
| GET | `/api/integrations` | any member | Connections, their status and last sync. Credentials are never returned |
| PUT | `/api/integrations` | `integrations.manage` | `{provider, settings, syncPatients}`. Changing the settings disconnects it until the credentials are entered again |
| PUT | `/api/integrations/[provider]/credentials` | `integrations.manage` | `{credentials:{...}}`. Tested **before** it is saved; stored encrypted and never shown again. 422 `connection_failed` |
| DELETE | `/api/integrations/[provider]/credentials` | `integrations.manage` | Disconnect: the stored key is removed |
| POST | `/api/integrations/[provider]/sync` | `integrations.manage` | Fetch what changed and stage it as an import run. 422 `sync_failed` |
| GET | `/api/cron/sync` | `CRON_SECRET` | The daily pull for every connected practice (one failure never stops the others) |

**No real practice-management vendor is implemented.** `mock_pms` returns synthetic records (`@example.invalid` addresses, 07700 900xxx numbers) so the whole path can be exercised. The adapter contract is in `src/lib/integrations/adapter.ts`; writing back to an external system is out of scope.
