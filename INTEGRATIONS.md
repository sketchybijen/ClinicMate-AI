# Integrations

**Status: only WhatsApp (Meta Cloud API, simulated and faked-Meta tested, never run against real Meta) and OpenAI/mock are implemented. No dental PMS integration exists. Nothing below is operational until it is implemented and tested.**

## Integration hub design (Phase 7)

An adapter-based foundation inside the monolith (`src/lib/integrations/`), so a PMS can be added without touching core modules.

```
interface PracticeSystemAdapter {
  id: string                                  // "csv", "dentally", ...
  capabilities: Set<Capability>               // declared, never assumed
  // every operation is optional; callers must check capabilities first
  listPatients?(since?: Date): AsyncIterable<ExternalPatient>
  getPatient?(externalId: string): Promise<ExternalPatient | null>
  listAppointments?(range): AsyncIterable<ExternalAppointment>
  checkAvailability?(query): Promise<Slot[]>
  createAppointment?(request): Promise<ExternalAppointment>
  handleWebhook?(event): Promise<void>
}
```

- **Capabilities** (`patients.read`, `patients.write`, `appointments.read`, `appointments.write`, `availability.read`, `documents.read`, `webhooks`) are declared per adapter. Calling an unsupported operation returns a typed `UnsupportedOperation` that the UI reports plainly ("this system does not support booking"); it never silently no-ops and the assistant never claims a booking or availability the adapter cannot verify.
- **External record mappings** (`external_record_mappings`): `system`, `external_id`, local entity/id, `sync_status`, `last_synced_at`, `last_error`, `source_of_truth` (`clinicmate` | `external`). Contact data records its source and last sync time.
- **No silent overwrite:** `upsert_patient_from_payload` fills blanks only and returns the fields that conflict; it is built and tested (Phase 2). Practice-scoped matching (`src/lib/patients/matching.ts`, `intake.ts`) links *certain* matches, queues *uncertain* ones in `patient_match_reviews` and creates the rest; imports and syncs will call `intakePatient(..., { mode: "batch" })`. Uncertain matches are never auto-merged. A different record number in the same PMS means a different person.
- **Jobs:** `sync_jobs` run through the existing database-backed job queue. **Errors** are stored on the job and mapping, never in ordinary logs with patient content.
- **Webhooks:** `webhook_events` already provides signature-checked, idempotent intake; each integration adds its own verifier.
- **Configuration:** `integrations` table per practice/location with encrypted credentials (same AES-256-GCM helper as WhatsApp tokens), enabled flag and status. `integrations.manage` permission.
- **Initial adapters:** CSV patient import (preview, validation, duplicate matching, row-level error report) and CSV export. Imported contacts get **no marketing consent**.

## Source of truth

ClinicMate owns communications, enquiries/leads, follow-up tasks, knowledge and automation config. A PMS owns clinical notes, authoritative imaging, clinical history and (initially) the diary. Where the PMS runs the diary, appointment requests are coordination only: the practice books in the PMS; ClinicMate records the external appointment reference.

## PMS investigation (desk research, 2026-11-30; not verified with vendors)

Findings are from public web pages only. **API access for any of these requires a vendor relationship that we do not have.** Confirm everything directly with the vendor before planning delivery.

| System | What public sources indicate | Unknown / to ask |
|---|---|---|
| **Dentally** (cloud PMS) | Has an API ([docs](https://docs.api.dentally.com/)), but access is **restricted to approved partners**: apply via Dentally's partner process, then a review, then sandbox access ([Partner API FAQ](https://help.dentally.com/en/articles/15956843-dentally-partner-api-faq-s)). Community posts suggest practices can issue read-only tokens from Developer Settings ([thread](https://community.dentally.com/integrations-api-47/api-access-312)); user-submitted, not authoritative. Some users report slow partner responses. | Scope (patients, appointments, availability, booking), webhooks, fees, whether an AI-receptionist use case is approved, data-protection terms |
| **Software of Excellence EXACT** (Henry Schein One, on-premises) | An API suite gives partners remote access to customer-hosted servers through a single entry point ([API docs](https://api.ex.softwareofexcellence.com/docs/), [partners](https://www.softwareofexcellence.com/en-gb/company/our-partners)); there is an integration-partner sign-up and Henry Schein One's [API Exchange](https://www.henryscheinone.com/dental-solutions/api-exchange/api-exchange-vendors/). Existing integrations include review and imaging tools. No public catalogue of API partners found. | Partner terms, what endpoints, per-practice installation/enablement, cost, UK availability |
| **Carestream Dental (R4)** | No public general-purpose developer API found. Carestream runs an [ISV partner programme](https://www.dentalproductsreport.com/view/carestream-dental-creates-software-partner-program) (largely US-era/US-focused sources); some third-party tools integrate with R4 via an API key flow ([example](https://support.dental-referrals.org/article/131-integrating-r4-carestream-orthotrac)). | Whether R4 has an official API for third parties in the UK, partner programme terms, imaging integration boundaries |

**Plan:** build CSV import/export first (works with any PMS that can export); apply for Dentally partner access and approach Software of Excellence and Carestream in parallel; design adapters so each can be added behind capabilities without schema changes. Do not build an integration against an unofficial or screen-scraped interface.

## WhatsApp (Meta Cloud API)

See WHATSAPP_SETUP.md. Implemented: webhook verification and signature check, atomic ingestion, delivery with retries and receipts, 24-hour window, opt-out, Embedded Signup (needs Meta Tech Provider approval), mock mode. **Not verified against real Meta.**

## OpenAI

`AI_MODE=live` calls the OpenAI API with structured outputs, validated with Zod and deterministic safety rules; `mock` is a deterministic offline engine. **The live path has never been called.** Supplier terms and data handling: DATA_PROTECTION.md.

## Email (Phase 4)

**Built, tested against fakes, NOT verified against real Resend.**

- Sending: `src/lib/email/client.ts` (`EMAIL_MODE=live|mock`, like WhatsApp). Replies go from the practice's own verified address; threading via In-Reply-To; retryable provider errors are retried with backoff.
- Receiving: `POST /api/webhooks/email` verifies a Svix-style signature on the raw body (5-minute tolerance), routes mail to a practice **only** by the unguessable token in the recipient address (`<token>@EMAIL_INBOUND_DOMAIN`), stores it through `ingest_inbound_email`, never copies the body into the event log, and acknowledges mail for unknown recipients without storing it.
- Delivery events (delivered, bounced, complained) update the message; a bounce marks the address invalid; a spam complaint withdraws email consent.
- **The assistant never sends email.** It drafts a suggestion (`message_suggestions`) that a person edits and sends; handovers and appointment-request tasks still happen.
- Before pilot, on a development Resend account: confirm the real inbound payload shape (this code follows the documented event names), the signature scheme, and domain verification responses.

## Practice management systems (Phase 7c)

**Contract defined, mock adapter only. NO REAL VENDOR IS IMPLEMENTED.**

- ClinicMate reads from a practice management system and never writes back to it.
- An adapter (`src/lib/integrations/adapter.ts`) turns the other system's patients into one shape; everything after that is the staged import machinery, so a sync links certain matches, sends uncertain ones to the review queue and creates only clear non-matches. Nothing staff have entered is overwritten.
- Credentials are encrypted with `WHATSAPP_TOKEN_ENCRYPTION_KEY` (AES-256-GCM), tested before they are saved, never returned by any route and never logged.
- `mock_pms` is a synthetic system for testing: `@example.invalid` addresses and 07700 900xxx numbers, which are reserved for fiction.
- Before pilot, for any real vendor: agree a data-processing position with them, confirm their API's rate limits and paging, map their patient statuses onto ours, and decide what "changed since" means in their system.

## Supabase Storage (patient documents)

**Built, tested against fakes, NOT verified against a real bucket.**

- `STORAGE_MODE=live` stores files in a bucket named `patient-documents`, which you must create in the Supabase dashboard and keep **private** (no public access). `mock` (the default) stores nothing and returns obviously fake `https://mock.storage.invalid/...` links.
- The server never proxies file content: it creates a signed upload URL (two minutes, one path) or a signed download URL (one minute), using the service-role key. No storage credentials ever reach the browser.
- Before pilot: create the bucket, set its own storage policies to deny everything for `anon` and `authenticated` (all access goes through the service role), confirm the upload PUT and the `list` metadata shapes, and check the region matches your data-protection documentation.
