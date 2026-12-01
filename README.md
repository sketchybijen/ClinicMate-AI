# ClinicMate AI

A dental practice operating platform for **UK independent private practices and small private groups (about 1–10 locations)**. It connects patient relationships, communications, appointment coordination, practice knowledge, follow-up automation and patient documents. It is **not** a clinical record system: existing practice management software keeps clinical notes, imaging and (initially) the diary.

Today it ships the patient CRM (profiles, contacts, consent ledger, enquiries, tasks, timeline, audit log, duplicate review, export and erasure), the foundation (organisations → practices → locations, roles and permissions, RLS), a WhatsApp receptionist assistant (administrative questions only; **never diagnoses, never confirms a booking**), a Knowledge Centre with draft/publish, appointment *requests*, and staff handover. See [BUILD_PLAN.md](BUILD_PLAN.md) for the roadmap and phase status.

Stack: Next.js 16 (App Router, TypeScript strict), Tailwind 4 + shadcn/ui, Supabase (Postgres, Auth, RLS), Meta WhatsApp Cloud API, OpenAI, Resend, Vercel.

> **Not ready for live patient data.** No audit log, consent ledger or DPIA yet; Meta and OpenAI have never been exercised for real (offline mock engines are the default). Development uses synthetic data only. See [SECURITY.md](SECURITY.md) and [DATA_PROTECTION.md](DATA_PROTECTION.md).

## Prerequisites

Node.js 20+ and npm; a Supabase project (free tier fine for development, **synthetic data only**).

## Run locally

```bash
npm install
cp .env.example .env.local     # fill in the Supabase values
npx supabase link --project-ref <ref>
npx supabase db push           # applies supabase/migrations
npm run dev                    # http://localhost:3000
```

Minimum variables: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` ([ENVIRONMENT_VARIABLES.md](ENVIRONMENT_VARIABLES.md)). In Supabase → Authentication → URL Configuration add `http://localhost:3000/auth/callback`. Keep `WHATSAPP_MODE=mock` and `AI_MODE=mock` until you have real credentials.

**Upgrading from the salon-era schema:** `supabase db push` applies migrations 10 and 11, which convert salons to practices (each with its own organisation and primary location) and map the old roles. Back up first.

## First use

1. Sign up, then complete **onboarding**: practice name, optional group name, first location (UK address) and opening hours. You become the organisation owner.
2. **Knowledge Centre**: enter business details, services and prices, FAQs and policies; **Publish** makes them available to the assistant. **Test your AI** previews answers without sending anything.
3. **Simulator** (mock mode): chat as a test patient; try an opening-hours question, an appointment request, a toothache message (handover) and an urgent one.

Roles: organisation owner, practice manager, dentist, receptionist, administrative staff. Add team members with the `add_practice_member` function (existing accounts only; invitation emails and a team screen come later). Users can belong to several practices; the sidebar shows a switcher.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server |
| `npm test` | All automated tests (no external services needed) |
| `npm run typecheck` / `npm run lint` | TypeScript strict / ESLint |
| `npm run check:env` | Which environment variables are set (never values) |
| `npx next build` | Production build |

## Known incomplete (as of Phase 8)

- No team-management screen or invitation email; no UI to add locations or practices (database, RPCs and permissions exist and are tested).
- No inbox, patient CRM, consent ledger, audit log, email, automations, calendar, documents or PMS integrations yet (Phases 2–7).
- Patients (Phase 2): no merge of two existing patients, no CSV import/export UI yet (the duplicate-safe import engine and review queue exist and are tested; the import screens are Phase 7), no UI to edit a patient's preferred location.
- Business details are edited for the **primary** location only until Knowledge Centre v2.
- Inbox (Phase 4): email untested against real Resend, attachments ignored, no WhatsApp templates, no email unsubscribe link (only a "Reply STOP" line).
- Automations (Phase 5): run daily, create tasks only; recall automation waits for appointments (Phase 6).
- Appointments (Phase 6): own diary only (no PMS sync), daily day-before reminders, no confirmation replies, no opening-hours or leave checks.
- Documents (Phase 7a): untested against a real storage bucket, no virus scanning, no in-browser preview, no bulk upload.
- Imports (Phase 7b): patients only, 20,000 rows per file, no undo.
- Integrations (Phase 7c): no real practice-management system is implemented, only a mock one; sync is read-only.
- **No screen has ever been opened in a browser, and there are no browser tests.** See `PILOT_CHECKLIST.md` section 7.
- Nothing verified against real Meta, OpenAI, Resend or Supabase Storage.

## Documentation

[PILOT_CHECKLIST](PILOT_CHECKLIST.md) · [BUILD_PLAN](BUILD_PLAN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [SECURITY](SECURITY.md) · [DATA_PROTECTION](DATA_PROTECTION.md) · [INTEGRATIONS](INTEGRATIONS.md) · [API_DOCUMENTATION](API_DOCUMENTATION.md) · [TESTING](TESTING.md) · [ENVIRONMENT_VARIABLES](ENVIRONMENT_VARIABLES.md) · [AI_PROMPTS](AI_PROMPTS.md) · [WHATSAPP_SETUP](WHATSAPP_SETUP.md) · [DEPLOYMENT](DEPLOYMENT.md)

## A note on Next.js 16

This project uses Next.js 16 (`proxy.ts` replaces middleware, route params are async). Read `node_modules/next/dist/docs/` before changing framework-level code.
