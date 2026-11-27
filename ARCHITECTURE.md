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

## Key patterns

- **Idempotency:** `webhook_events(source,event_id)` unique; `messages(salon_id,wa_message_id)` unique; `messages(in_reply_to)` unique for AI replies, so a retried job can never send two answers; `jobs.dedupe_key` unique.
- **Retries:** `claim_jobs()` picks due jobs with `FOR UPDATE SKIP LOCKED`, increments `attempts`, and re-claims jobs stuck in `processing` for 5+ minutes. Failures back off exponentially up to `max_attempts`, then become `dead` and surface to staff.
- **Secrets:** WhatsApp tokens are encrypted before insert. The `authenticated` role has no SELECT grant on that column, so a leaked browser session cannot read it.
- **Retention:** `purge_expired_data()` runs from a daily cron route.

## Infrastructure and cost

Vercel (Pro recommended for per-minute cron) + Supabase (Free for dev, Pro for pilot) + OpenAI usage + Resend free tier + optional Sentry free tier. Expected total roughly $50–75/month at pilot scale, well below the $200 ceiling.
