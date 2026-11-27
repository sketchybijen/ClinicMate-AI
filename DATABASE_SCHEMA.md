# Database Schema

Source of truth: `supabase/migrations/`. Apply with `npx supabase db push` (linked project) or `npx supabase db reset` (local). Never edit tables in the dashboard.

| Migration | Contents |
|---|---|
| `20261127000001_core_tables.sql` | All 14 tables, indexes, constraints, `updated_at` triggers, sign-up profile trigger |
| `20261127000002_rls_and_grants.sql` | RLS policies, membership helper functions, column-level grants |
| `20261127000004_uk_address_and_phone.sql` | Structured UK address on `salons`, postcode and +44 phone check constraints, new onboarding RPC signature |
| `20261127000005_whatsapp_messaging.sql` | `ingest_inbound_message`, `record_message_status`, `queue_outbound_message` (atomic, service role only) and `messages.sent_by` |
| `20261127000003_functions.sql` | `create_salon_with_owner`, `claim_jobs`, `search_faqs`, `dashboard_summary`, `purge_expired_data` |

## Tables

All tables use UUID primary keys and `timestamptz`. Salon-owned tables carry `salon_id` with `ON DELETE CASCADE`.

| Table | Purpose | Notable constraints |
|---|---|---|
| `users` | Profile row for each `auth.users` account (created by trigger) | PK references `auth.users` |
| `salons` | Business profile, structured UK address (`address_line1/2`, `city`, `postcode`), phone (E.164 +44), opening hours (JSON), timezone, currency | `category` in nails, lashes_brows, hair, beauty, other |
| `salon_members` | Who belongs to which salon | role in owner/admin/staff; unique (salon_id, user_id) |
| `salon_settings` | AI on/off, policies, booking instructions, notification emails, retention days | 1:1 with salon |
| `whatsapp_accounts` | Connected WhatsApp number | unique salon_id, unique phone_number_id; token stored encrypted |
| `customers` | One per WhatsApp number per salon; opt-out flag | unique (salon_id, wa_id) |
| `conversations` | One thread per customer; AI pause flag, collected appointment draft, 24h-window timestamp, inbox preview | unique (salon_id, customer_id) |
| `messages` | Inbound/outbound messages with delivery status and AI metadata | unique (salon_id, wa_message_id); unique AI reply per inbound |
| `services` | Name, category, description, price, duration, active flag; full-text index | price >= 0, duration 5–600 |
| `faqs` | Question/answer; full-text index | |
| `appointment_requests` | Collected request | status in PENDING, CONTACTED, CONFIRMED, DECLINED, CANCELLED (default PENDING) |
| `handoffs` | Human-handover cases | reason enum; one **open** handoff per conversation |
| `webhook_events` | Dedupe log of Meta events | unique (source, event_id) |
| `jobs` | Background work queue | unique dedupe_key; status pending/processing/completed/failed/dead |

## Row Level Security summary

| Table | Members can | Roles |
|---|---|---|
| salons | read; update | update: owner, admin |
| salon_members | read team | insert/update/delete: owner only, never the `owner` role |
| salon_settings | read; update | update: owner, admin |
| services, faqs | read; insert/update/delete | write: owner, admin |
| conversations | read; update pause/status/unread only | any member |
| appointment_requests | read; update **status only** | any member |
| handoffs | read; update status/resolution | any member |
| customers, messages | read only | server writes via service role |
| whatsapp_accounts | read status columns only (token not granted) | server writes |
| webhook_events, jobs | nothing | service role only |
| anon | nothing on any table | |

Column-level grants block edits to `salon_id`, customer details on requests, and anything not listed above. The test suite in `tests/db/rls.test.ts` (66 tests) covers cross-salon reads, writes, deletes, column grants, anonymous access, roles, dedupe constraints, job claiming and retention.

## Functions

- `create_salon_with_owner(...)` creates salon + owner membership + settings for `auth.uid()`; fails if the user already has a salon.
- `claim_jobs(limit, job_id)` atomic job claim; service role only.
- `search_faqs(salon_id, query, limit)` full-text ranked FAQ lookup (security invoker, so RLS applies).
- `dashboard_summary(salon_id)` counts for the overview.
- `ingest_inbound_message(...)` one transaction: webhook-event dedupe, customer upsert, conversation upsert, message insert, conversation summary and unread count, processing job. Returns `{duplicate: true}` for repeats. Service role only.
- `record_message_status(...)` delivery receipts; status only moves forward (queued, sent, delivered, read); duplicates ignored. Service role only.
- `queue_outbound_message(...)` creates the outbound message and its send job; checks the conversation belongs to the salon; idempotent per inbound message for AI replies. Service role only.
- `purge_expired_data()` deletes conversations older than each salon's `data_retention_days`, orphaned customers, and old webhook/job rows; service role only.
