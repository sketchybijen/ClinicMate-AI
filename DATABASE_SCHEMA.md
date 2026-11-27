# Database Schema

Source of truth: `supabase/migrations/`. Apply with `npx supabase db push` (linked project) or `npx supabase db reset` (local). Never edit tables in the dashboard.

| Migration | Contents |
|---|---|
| `20261127000001_core_tables.sql` | All 14 tables, indexes, constraints, `updated_at` triggers, sign-up profile trigger |
| `20261127000002_rls_and_grants.sql` | RLS policies, membership helper functions, column-level grants |
| `20261127000004_uk_address_and_phone.sql` | Structured UK address on `salons`, postcode and +44 phone check constraints, new onboarding RPC signature |
| `20261127000005_whatsapp_messaging.sql` | `ingest_inbound_message`, `record_message_status`, `queue_outbound_message` (atomic, service role only) and `messages.sent_by` |
| `20261127000006_embedded_signup.sql` | `whatsapp_accounts.registration_pin_encrypted` and `connected_via` (not granted to browser sessions) |
| `20261127000007_ai_decisions.sql` | `apply_ai_decision`: one transaction for reply + collected fields + handover/pause + appointment request |
| `20261127000008_message_arrival_time.sql` | Replaces `ingest_inbound_message` so messages are ordered by our arrival time, not WhatsApp's whole-second timestamp |
| `20261127000009_knowledge_centre.sql` | Draft/published knowledge: `status` and `draft` on services and FAQs, new `knowledge_entries` table, new policy and parking fields, keywords and additional info, rebuilt weighted search vectors, `publish_knowledge`, `discard_knowledge_drafts`, `search_knowledge`, `apply_ai_decision` v2 (non-pausing handovers, keeps the customer's name), column grants tightened |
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
| salons | read; update category, timezone and currency only | owner, admin. Business details change through a draft, then publish |
| salon_members | read team | insert/update/delete: owner only, never the `owner` role |
| salon_settings | read; update AI switch, notification and retention settings; write `draft` | owner, admin. Policies change through a draft, then publish |
| services, faqs, knowledge_entries | read; create (always starts as a draft); write the `draft` column; delete | owner, admin. **Live columns and `status` cannot be written by browser sessions**; `publish_knowledge` promotes drafts |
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
- `apply_ai_decision(...)` applies an AI turn atomically and idempotently (a retry returns the existing reply and does nothing else). Appointment requests are always created `PENDING`. Service role only.
- `purge_expired_data()` deletes conversations older than each salon's `data_retention_days`, orphaned customers, and old webhook/job rows; service role only.

## Knowledge Centre data model (migration 9)

No tables were duplicated. The live (published) content stays in the existing tables:

| Content | Table | Draft mechanism |
|---|---|---|
| Services, FAQs | `services`, `faqs` | `status` (`draft` = never published, `published`) and `draft` jsonb holding pending edits to a published row |
| Custom information (information, promotions, instructions) | `knowledge_entries` (new) | Same |
| Business details, opening hours, parking | `salons` and `salon_settings.parking_directions` | `salon_settings.draft` -> `business` |
| Policies, payment methods, preparation, greeting | `salon_settings` | `salon_settings.draft` -> `policies` |

- The AI reads only `status = 'published'` rows and the live columns. `publish_knowledge(salon)` applies every pending draft in one transaction; any CHECK violation aborts the whole publish. `discard_knowledge_drafts(salon)` deletes never-published rows and clears pending edits. Both are `SECURITY DEFINER` with an owner/admin check inside.
- A trigger forces rows inserted by signed-in users to `draft`; rows inserted by the server (service role) stay `published`, so seeds and the simulator are unaffected.
- `salon_settings` records `knowledge_version`, `knowledge_published_at` and `knowledge_published_by`. Each row's `updated_at` records when it last changed.
- `search_knowledge(salon, terms[], limit)` ranks published services, FAQs and active, unexpired custom information by OR-matching stemmed terms (the app passes the customer's words, synonyms and recent context). Terms are validated against `^[a-z0-9]{2,30}$`. Search vectors are weighted: name and the owner's keywords highest.
- `apply_ai_decision` v2 takes `p_pause_ai`. Sensitive handovers pause the AI; "information not available" follow-ups do not.
