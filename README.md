# ClinicMate AI

An AI WhatsApp receptionist for independent beauty salons. It answers routine questions from each salon's own information, collects appointment requests, and hands complicated conversations to staff. **The AI never confirms a booking; the salon does.**

Stack: Next.js 16 (App Router, TypeScript strict), Tailwind 4 + shadcn/ui, Supabase (Postgres, Auth, RLS), Meta WhatsApp Cloud API, OpenAI, Resend, Vercel.

> Status: foundation, WhatsApp plumbing, the AI receptionist, appointment requests and handover are built and tested locally, with an in-app simulator. Nothing has been verified against real Meta, and the real OpenAI engine has never been called (an offline mock engine is used by default). See [BUILD_PLAN.md](BUILD_PLAN.md) for what works, what does not yet, and what is simulated.

## Prerequisites

- Node.js 20+ (tested on 25) and npm
- A Supabase project (free tier is fine for development)
- Optional for Phase 1: Docker Desktop, if you want a local Supabase stack

## Run locally

```bash
npm install
cp .env.example .env.local     # then fill in the Supabase values
npx supabase link --project-ref <ref>
npx supabase db push           # applies supabase/migrations
npm run dev                    # http://localhost:3000
```

Minimum variables for Phase 1: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. In Supabase → Authentication → URL Configuration add `http://localhost:3000/auth/callback` as a redirect URL. For quick local testing you can turn off "Confirm email".

Keep `WHATSAPP_MODE=mock` and `AI_MODE=mock` until you have real credentials. Mock mode never contacts Meta or OpenAI and is labelled as simulated everywhere it is used.

## Knowledge Centre

**Knowledge Centre** in the sidebar is where you manage everything the AI receptionist knows: business details, opening hours, services and prices, FAQs, policies and custom information. Changes are saved as drafts and only reach customers when you click **Publish**. **Test your AI** lets you chat as a customer, see which of your information was used and when it would hand over, without saving anything. This needs the database migrations in `supabase/migrations/` applied in order (the newest is 9).

## Trying it without Meta or OpenAI

Run `npm run check:env` to see what is configured. In mock mode (the default) the dashboard has a **Simulator** page: chat as a test customer and watch the receptionist answer, collect an appointment request or hand over to staff. Nothing leaves your machine. See [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) and [AI_PROMPTS.md](AI_PROMPTS.md) for what the AI can and cannot do.

## Trying WhatsApp without Meta

With the app running and a salon connected in mock mode, `node --env-file=.env.local scripts/simulate-whatsapp.mjs --phone-number-id <id> --text "Hi"` sends a correctly signed **simulated** webhook. See [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) for the full walkthrough and for what has and has not been verified against real Meta.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server |
| `npm test` | All automated tests (no external services needed) |
| `npm run check:env` | Shows which environment variables are set (never their values) and what each mode still needs |
| `npm run typecheck` | TypeScript strict check |
| `npm run lint` | ESLint |
| `npx next build` | Production build |

## Documentation

[BUILD_PLAN](BUILD_PLAN.md) · [ARCHITECTURE](ARCHITECTURE.md) · [DATABASE_SCHEMA](DATABASE_SCHEMA.md) · [API_DOCUMENTATION](API_DOCUMENTATION.md) · [WHATSAPP_SETUP](WHATSAPP_SETUP.md) · [AI_PROMPTS](AI_PROMPTS.md) · [TESTING_CHECKLIST](TESTING_CHECKLIST.md) · [DEPLOYMENT](DEPLOYMENT.md)

## Security notes

- Never commit `.env.local`. Only `NEXT_PUBLIC_*` values reach the browser.
- The service-role key lives only in server code (`src/lib/supabase/admin.ts` imports `server-only`).
- Every table has Row Level Security; see [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## A note on Next.js 16

This project uses Next.js 16, which differs from older versions (`proxy.ts` replaces middleware, route params are async). Read `node_modules/next/dist/docs/` before changing framework-level code.
