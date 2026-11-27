# ClinicMate AI — Architecture

One Next.js application on Vercel, one Supabase project. No other servers.

```
Customer ──WhatsApp──> Meta Cloud API ──webhook──> POST /api/webhooks/whatsapp
                                                      │ verify signature, dedupe,
                                                      │ store message, insert job, 200 OK
                                                      ▼
                                           jobs table ──after()/cron──> worker
                                                                          │
                       ┌──────────────────────────────────────────────────┤
                       ▼                                                  ▼
              lib/ai (OpenAI, JSON output)                    lib/whatsapp (send, 24h window)
                       │ validated by app code only
                       ▼
              lib/handoff, lib/appointments  ──> Supabase Postgres (RLS)
                                                      ▲
Salon staff ──browser──> Next.js dashboard + /api/* ──┘ (user session, RLS enforced)
```

## Trust boundaries

1. **Browser → API.** Authenticated by Supabase session cookie. `requireSalonContext()` loads the user's membership and derives `salonId`; clients never send a trusted salon id. Queries use the user-scoped client, so Postgres RLS enforces isolation even if application code has a bug.
2. **Meta → webhook.** No cookie. Authenticated by `X-Hub-Signature-256` HMAC using the app secret. Uses the service-role client, always with a salon id resolved from `phone_number_id`.
3. **AI → application.** The model only returns JSON. It cannot reach the database or WhatsApp. Application code validates the JSON (zod), applies deterministic safety rules that can override the model, and only then executes actions.
4. **Cron → API.** `Authorization: Bearer $CRON_SECRET`.

## Code layout

```
src/app/            Routes: (auth) pages, onboarding, dashboard, api/*
src/proxy.ts        Session refresh + optimistic redirects (Next 16 "proxy", formerly middleware)
src/lib/supabase/   server (cookie session), client (browser), admin (service role, server-only)
src/lib/api/        auth context, error classes, response envelope
src/lib/validation/ zod schemas shared by routes and forms
src/lib/security/   AES-256-GCM secret encryption (signature checks arrive in Phase 2)
src/lib/database/   Query modules used by pages and routes
src/lib/whatsapp/   (Phase 2) client, webhook parsing, signature, sending
src/lib/ai/         (Phase 3) prompt loading, retrieval, response schema, safety rules
src/lib/notifications/ (Phase 4) Resend emails
src/components/     ui (shadcn), dashboard, settings, ...
supabase/migrations Versioned SQL; the only way schema changes
tests/              db (RLS via PGlite), unit, api
```

Rule: route handlers and React components stay thin. Business logic lives in `src/lib/*` so it can be tested without HTTP.

## The AI receptionist

For each inbound message the job worker runs: gate (paused, AI off, opted out, already answered) -> deterministic handover rules (the model is skipped for sensitive topics) -> model call through a provider (`mock` or `openai`, chosen by `AI_MODE`) -> schema validation -> reply validation -> appointment-field validation -> one transaction (`apply_ai_decision`) that queues the reply, saves collected fields, opens a handover and pauses the AI, or creates a `PENDING` appointment request -> a `send_message` job delivers it through the WhatsApp provider (`mock` or `live`, chosen by `WHATSAPP_MODE`). The model only influences what is said; code decides what happens. See AI_PROMPTS.md.

## Knowledge Centre and publishing

Owners edit their information in the Knowledge Centre. Every edit is a **draft**: new rows start unpublished, and edits to published rows are held in a `draft` column, so what customers are told never changes mid-edit. **Publish** validates (friendly errors in the app, CHECK constraints in the database) and promotes everything in one transaction. The AI receptionist reads only published content, retrieved per question with PostgreSQL full-text search (OR semantics, synonyms, recent conversation context, the owner's own keywords). **Test Your AI** runs the same decision code without saving anything and can include drafts as a preview. Browser sessions cannot write live columns at all, so the draft step cannot be bypassed. Details: DATABASE_SCHEMA.md.

## Modules (2.0 plan)

A modular monolith: one Next.js app and one database, each module a folder under `src/lib/<module>` with its routes and screens, sharing auth, RLS, the job queue and the WhatsApp layer. Built: AI Receptionist, Knowledge Centre. Planned: Customer CRM, Lead Management, Appointment Management, Follow-up and Campaigns, Business Insights; Staff Handover has its backend but no screens yet. See BUILD_PLAN.md.

## Key patterns

- **Idempotency:** `webhook_events(source,event_id)` unique; `messages(salon_id,wa_message_id)` unique; `messages(in_reply_to)` unique for AI replies, so a retried job can never send two answers; `jobs.dedupe_key` unique.
- **Retries:** `claim_jobs()` picks due jobs with `FOR UPDATE SKIP LOCKED`, increments `attempts`, and re-claims jobs stuck in `processing` for 5+ minutes. Failures back off exponentially up to `max_attempts`, then become `dead` and surface to staff.
- **Secrets:** WhatsApp tokens are encrypted before insert. The `authenticated` role has no SELECT grant on that column, so a leaked browser session cannot read it.
- **Retention:** `purge_expired_data()` runs from a daily cron route.

## Infrastructure and cost

Vercel (Pro recommended for per-minute cron) + Supabase (Free for dev, Pro for pilot) + OpenAI usage + Resend free tier + optional Sentry free tier. Expected total roughly $50–75/month at pilot scale, well below the $200 ceiling.
