# Data Protection (UK GDPR, DPA 2018, PECR)

This is the working data-protection plan for ClinicMate AI. It is an engineering and product document, **not legal advice**; have it reviewed by a qualified data-protection adviser before live patient data is processed.

## Roles

- **Dental practice (customer): controller** for its patients' personal data.
- **ClinicMate: processor**, acting on the practice's documented instructions (a Data Processing Agreement is required for each practice). ClinicMate is a controller only for its own account/billing data and staff user accounts.
- **Sub-processors:** Supabase, Vercel, OpenAI, Meta (WhatsApp Cloud API), Resend, Sentry (optional).

Patient data includes **special category (health) data** wherever it reveals health: appointment reasons, symptoms in messages, treatment enquiries, documents. Treat all patient communications as potentially special category.

## Required before processing live patient data

1. **DPIA** (UK GDPR Art. 35): required because of large-scale health data and new technology (AI). Cover purpose, necessity, data flows (below), risks (wrong AI answer, mis-sent message, cross-tenant leak, over-retention), mitigations, residual risk, DPO/adviser sign-off. Owner: founder with adviser. **Status: not started.**
2. **DPA** with each practice and with each sub-processor; International transfer mechanism (UK IDTA/Addendum, adequacy) for any non-UK processing; choose UK/EU regions where available.
3. **Lawful basis and Art. 9 condition** documented by each practice (typically contract/legitimate interests for administration; Art. 9(2)(h) health care provision). Confirm with the practice; ClinicMate configures, the practice decides.
4. **Privacy notice wording** for practices to give patients (what the assistant is, that AI is used, who staff are, retention).
5. **Retention schedule** agreed with each practice (clinical retention is the PMS's job; ClinicMate keeps communications only as long as needed).
6. **Subject-rights process** (access, rectification, erasure, restriction, portability, objection) with the SLAs below.
7. **Breach procedure** (SECURITY.md).

## Data map (current)

| Data | Where | Why | Retention today |
|---|---|---|---|
| Patient profile: name, date of birth, status, contacts (phone, email), preferences, external (PMS) ids | `patients`, `patient_contacts`, `patient_preferences`, `patient_external_ids` | Run the practice's patient relationships | Kept until erased by the practice (staff-created, imported and consented patients are never auto-deleted); abandoned WhatsApp-only enquiries are purged with their conversations |
| Consent ledger | `consent_records` | Prove what the patient agreed to, and when | Append-only; removed only with the patient (erasure) |
| Enquiries, tasks | `leads`, `lead_activities`, `follow_up_tasks` | Follow-up | With the patient |
| Audit log | `audit_logs` | Accountability: who accessed or changed what (never the values) | Kept after erasure of the patient (ids and reason only); retention period to be set with the DPIA |
| Messages (both directions) | `messages` | Conversation history, audit of what the assistant said | Per-practice `data_retention_days` (30–3650, default 365) |
| Appointment requests | `appointment_requests` | Staff follow-up | Deleted with the patient/conversation (cascade) |
| Handover records | `handoffs` | Escalation tracking | Cascade |
| Webhook payloads | `webhook_events` | Idempotency/debug | 30 days |
| Staff accounts | `auth.users`, `users`, memberships | Access | Until removed |
| WhatsApp access tokens | `whatsapp_accounts` (encrypted) | Sending | Until disconnected |

Not yet built: documents, email, automations, appointments (Phases 4–7).

## AI and data minimisation

- The model receives: the practice's **published** knowledge, the recent conversation text, and the patient's latest message. It does **not** receive the patient's phone number or name unless the patient states a name in the conversation (the booking flow asks for a name). No database access.
- **No training on identifiable patient data.** Use the OpenAI API under terms that exclude training and (where available) zero-data-retention; record the agreement in the supplier register. Never use patient conversations to fine-tune or evaluate models without anonymisation and the practice's written agreement.
- The assistant gives **administrative information only**. Clinical or urgent content is not answered by the model: it is detected by code, answered with fixed wording and handed to staff (see AI_PROMPTS.md). Prompts and rules should be reviewed by a clinician at the pilot practice before go-live.
- AI replies are stored with metadata (intent, prompt version, handover reason) for accountability.

## PECR and marketing

- Service messages (replying to a patient who messaged us; appointment reminders the patient expects) are not marketing.
- **Marketing and promotional messages need valid consent** (PECR/UK GDPR; WhatsApp opt-in policy). **Imported or synchronised contact details are never treated as marketing consent.** Consent is recorded only from evidence (the patient's own opt-in, with source, wording and timestamp) in a consent ledger (Phase 2) and checked by a single eligibility function before any automated send (Phase 5): consent, suppression/opt-out, WhatsApp 24-hour window and template rules, quiet hours, frequency caps, maximum attempts, stop conditions.
- Every automation supports manual-approval mode (default) and automatic mode, idempotency keys and an audit trail.
- **Email (PECR):** replies to a patient who wrote to us are service communications; the assistant never emails by itself; staff replies are blocked when the patient has withdrawn service email or reported our email as spam; **marketing templates cannot be sent** until the consent and suppression checks of Phase 5. Bounced addresses are marked invalid and not used again until the patient writes from them.
- **Marketing (PECR):** a marketing message needs a recorded grant for that channel, with written evidence of the patient's own agreement; imported or typed-in contact details never count. The check and the send are one database step, every marketing message carries a "Reply STOP" line and is flagged `purpose = marketing`, and a STOP or withdrawal overrides earlier grants. Recall invitations are treated the same way; appointment reminders and replies to a patient who wrote to us are service messages. Practices should confirm this classification with their own advisers.
- **Appointment reminders** are treated as service messages: sent only if the patient has not withdrawn service/reminder consent or opted out, only to a valid address, with fixed wording (date, time, place only; no treatment, no prices, no clinical detail) and a "Reply STOP" line. A patient who cannot be contacted gets a task for staff instead. Appointment notes are administrative only; staff are told not to record clinical information there.
- **Patient documents (special category data):** clinical documents are visible only to clinicians (`documents.clinical`); every opening of a file is recorded in the audit log with who, what and when, never the contents. Deleting a document removes the file from storage and keeps a metadata tombstone for the audit trail. Erasing a patient deletes their documents and queues every file for removal, so an erasure reaches the files too. Files are stored in a private bucket in the European region of the Supabase project and are never served without a short-lived signed link.
- **Imports and exports:** imported contact details are never consent — rows arrive as `source = 'csv_import'`, which the consent ledger cannot turn into a grant, and no automation messages an imported patient. Staged import data is invisible to users and deleted as soon as the run ends; failures are recorded by row number and reason only. Every export of the patient list is written to the audit log (who, when, how many rows) before the file is produced.
- **Other systems:** a practice-management sync is read-only; records arrive as `source = 'pms_sync'` and are never consent to contact anyone. Credentials for another system are encrypted at rest and cannot be read by any signed-in user. No real vendor is connected yet, so no patient data currently leaves the application this way.
- Opt-out: a patient sending STOP/UNSUBSCRIBE (whole-message match; "cancel" is not a keyword) is recorded in the consent ledger and the stop flag is set immediately; no confirmation message is sent yet (Phase 4/5). Staff can record a withdrawal or a fresh opt-in with evidence.

## Subject rights (design targets)

| Right | How it will be met |
|---|---|
| Access / portability | **Built:** per-patient JSON export (`export_patient_data`, `patients.export`: managers and owners), logged in the audit log |
| Rectification | Edit patient record; external-record sync never silently overwrites (Phase 7) |
| Erasure | **Built:** `erase_patient` (`patients.delete`: managers and owners; reason required) removes the patient and everything attached (contacts, preferences, consent, enquiries, tasks, conversations, messages, handovers, appointment requests), raw webhook payloads and queued jobs that mention them; an audit entry (ids and reason, no content) remains. Documents and backups: Phase 7 / backup procedure |
| Restriction / objection | **Built:** withdrawing "all messages" (or a patient sending STOP on WhatsApp) records a ledger entry and sets the stop flag every sender checks |
| Response time | One calendar month (practice as controller); ClinicMate assists within 5 working days |

## Retention and deletion

- Current: per-practice purge of stale conversations (daily), webhook payloads 30 days, orphan patients removed.
- Planned: `retention_policies` per document category and communication type, review dates, deletion workflow with approval, and deletion confirmation logged (Phase 7). Clinical records and authoritative imaging remain in the PMS and are **not** ClinicMate's to retain.

## Supplier register (to complete)

| Supplier | Purpose | Data | Region/transfer | DPA / terms | Status |
|---|---|---|---|---|---|
| Supabase | DB, auth, storage | All app data | Choose London/EU | DPA | To do |
| Vercel | Hosting | Request/response transit | Set function region `lhr1` | DPA | To do |
| OpenAI | Text generation | Conversation text (minimised) | US processing unless EU residency agreed | DPA + zero-retention/no-training | To do |
| Meta (WhatsApp Cloud API) | Message transport | Message content, phone numbers | Meta global infrastructure | Meta Business/WhatsApp terms; practice-owned WABA | To do |
| Resend | Email | Email addresses and content | Check region | DPA | To do |
| Sentry (optional) | Errors | Scrub PII | Check region | DPA | Off by default |

## Practice-facing onboarding checklist

DPA signed · DPIA reviewed with the practice · privacy notice updated · assistant wording and urgent-symptom signposting reviewed by a clinician · retention period chosen · who may access what (roles) agreed · WhatsApp number owned by the practice · escalation contact and out-of-hours emergency instructions entered in the Knowledge Centre.
