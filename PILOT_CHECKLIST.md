# Pilot checklist

What must be true before a real dental practice uses ClinicMate with real patients. Nothing here is
optional-but-nice: each item is something that could harm a patient, a practice or you if skipped.

Everything built so far has been tested against the real database schema and against fakes for every
external service. **No part of this system has been run against real Meta, OpenAI, Resend or Supabase
Storage, and no screen has been opened in a browser.** That is the gap this checklist closes.

---

## 1. Before anything else

- [ ] **Decide who the data controller is.** The practice is the controller; you are the processor.
      You need a written data-processing agreement with each practice before they put a patient in.
- [ ] **Register with the ICO** as a data processor, and have your own privacy notice.
- [ ] **Professional indemnity / cyber insurance** that covers handling dental records.
- [ ] Ask the practice which **retention period** applies to them (adult dental records are commonly
      kept 11 years, children's to age 25) and set `practice_settings.data_retention_days` to match.
      The purge removes conversations older than this: check the number before the first run.

## 2. Infrastructure

- [ ] A **separate Supabase project** for production, in a UK or EU region, with a different service
      role key from development.
- [ ] Apply migrations **1 to 22 in order** (`npx supabase db push`). Confirm `/api/health` returns
      `"database":"ok"`.
- [ ] Create the **private** storage bucket `patient-documents`. Confirm it is not public and that
      `anon` and `authenticated` have no storage policies: all access goes through the service role.
- [ ] Set every environment variable from `ENVIRONMENT_VARIABLES.md`. Generate
      `WHATSAPP_TOKEN_ENCRYPTION_KEY` and **back it up somewhere you will still have in a year**:
      losing it means every stored WhatsApp token and integration credential is unreadable.
- [ ] Turn on **point-in-time recovery** and confirm you can restore to a new project. Practise it once.
- [ ] Set `CRON_SECRET` and confirm each cron path runs on schedule: `/api/cron/jobs`,
      `/api/cron/purge`, `/api/cron/automations`, `/api/cron/reminders`, `/api/cron/sync`.
- [ ] Decide whether Vercel's daily cron frequency is enough. Reminders are sent once a day; if the
      practice wants them earlier or more often, that needs a paid plan or an external scheduler.

## 3. Security

- [ ] **Enable MFA** in Supabase Auth and require it for owners and practice managers.
- [ ] Rotate the service role key after any contractor or AI tool has had access to a `.env` file.
- [ ] Confirm `SUPABASE_SERVICE_ROLE_KEY` is set only as a server environment variable and never with
      a `NEXT_PUBLIC_` prefix.
- [ ] Run `npm run test` and confirm `tests/db/security-invariants.test.ts` passes against the
      production migration set. It proves every table has row-level security, no table is reachable by
      anonymous callers, secrets are not readable by signed-in users, and the server-only functions
      cannot be called from the browser.
- [ ] Decide what happens to uploaded files: there is **no virus scanning**. Either add scanning
      before patients or third parties can upload, or keep uploads to staff only (which is the case now).
- [ ] Set up error reporting (`SENTRY_DSN`) with PII scrubbing, and check a sample event contains no
      patient data.

## 4. Each integration, on a development account first

- [ ] **WhatsApp**: connect a test number, send and receive, confirm the 24-hour window behaviour and
      that an inbound message creates a conversation. Approved message templates are **not built**, so
      the practice cannot start a WhatsApp conversation outside the window.
- [ ] **Email (Resend)**: verify the sending domain, send a real reply, and confirm the **inbound
      webhook payload and signature shape match what the code expects** (this has only been tested
      against fakes). Send a bounce and a spam complaint from a test mailbox and confirm the address is
      marked invalid and consent withdrawn.
- [ ] **OpenAI**: use an account with no-training, zero-retention terms. Confirm `AI_MODE=live` only
      after reading `AI_PROMPTS.md` and running the simulator against the practice's own knowledge.
- [ ] **Storage**: upload, confirm, download and delete a real file end to end, then check the file is
      actually gone from the bucket after the purge runs.
- [ ] **Practice management system**: none is implemented. If the practice expects a sync, say so
      plainly and agree what happens instead.

## 5. The practice's own content

- [ ] Every service, price and opening time in the knowledge centre is **entered and published by the
      practice**, not by you, and a clinician has reviewed anything marked for clinical review.
- [ ] The assistant's answers have been tried in the simulator against at least 20 realistic questions,
      including: a price it does not know, an emergency, a complaint, a request for clinical advice,
      and a request to speak to a person. Confirm it hands over rather than inventing an answer.
- [ ] Confirm the assistant **never** gives clinical advice, quotes a price that is not in the knowledge
      centre, or offers an appointment time. It collects a request; a person books it.

## 6. Data protection, with the practice

- [ ] The practice's **privacy notice** tells patients that messages are handled by this system and
      that an assistant drafts replies.
- [ ] Consent: confirm the practice understands that imported contact details are not consent, and that
      marketing and recall messages need a recorded grant with written evidence.
- [ ] Walk through a **subject access request** (`/api/patients/[id]/export`) and an **erasure**
      (`/api/patients/[id]/erase`) with the practice manager, on a synthetic patient.
- [ ] Agree who in the practice can see clinical documents, and check their roles match.
- [ ] Record the practice's **retention**, **lawful basis** and **DPA** in writing before go-live.

## 7. The screens, in a browser

**None of the screens have ever been opened.** Before a practice sees them, go through at least:

- [ ] Sign up, create an organisation and practice, invite a second user, switch practices.
- [ ] Inbox: read a conversation, reply, assign it, add an internal note, use a template.
- [ ] Settings: connect email, set automations, add a practitioner, open the integrations page.
- [ ] Calendar: book, reschedule, cancel, mark no-show; check the booking-requests panel.
- [ ] Patients: search, open a profile, record consent, upload a document, export the list.
- [ ] Import: run the wizard with a synthetic CSV of about 50 rows, including deliberate problems.
- [ ] Check all of the above on a phone screen width, and with keyboard only.

## 8. Day one with the practice

- [ ] Start with **`WHATSAPP_MODE`, `EMAIL_MODE` and `AI_MODE` set to mock** for the first day, so
      staff can click through everything without anything reaching a patient.
- [ ] Import a small batch of patients first (20 or so), check the review queue, then the rest.
- [ ] Agree a named person at the practice to review the assistant's suggestions daily for the first
      two weeks, and a way for them to tell you when it gets something wrong.
- [ ] Agree what happens out of hours and what the practice tells patients about response times.
- [ ] Have a written **rollback plan**: how to turn the assistant off (`AI_MODE=mock`), how to stop all
      outbound messages, and who to call.

---

## Known gaps a practice must be told about

| Area | Gap |
|---|---|
| WhatsApp | No approved templates, so the practice cannot open a conversation outside the 24-hour window |
| Email | Attachments are ignored; HTML email is reduced to plain text; no unsubscribe link, only "Reply STOP" |
| Assistant | Never books appointments or quotes availability; answers for the primary location unless the conversation has its own |
| Appointments | The practice's own diary only, with no sync to practice-management software; one reminder the day before; no opening-hours or leave checks when booking |
| Recall | Not built: there is no automatic recall by due date yet |
| Documents | No virus scanning, no preview in the browser, no versions, no bulk upload |
| Imports | Patients only, 20,000 rows per file, and no undo |
| Integrations | No real practice-management system; the only adapter is a mock one |
| Reporting | No analytics or reporting screens |
