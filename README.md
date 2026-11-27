# ClinicMate AI

An AI WhatsApp receptionist for independent beauty salons. It answers routine questions from each salon's own information, collects appointment requests, and hands complicated conversations to staff. **The AI never confirms a booking; the salon does.**

Stack: Next.js 16 (App Router, TypeScript strict), Tailwind 4 + shadcn/ui, Supabase (Postgres, Auth, RLS), Meta WhatsApp Cloud API, OpenAI, Resend, Vercel.

> Status: Phases 1-2 of 7 (foundation, WhatsApp plumbing) are built and tested locally. Nothing has been verified against real Meta yet and the AI arrives in Phase 3. See [BUILD_PLAN.md](BUILD_PLAN.md) for what works, what does not yet, and what is simulated.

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

## Trying WhatsApp without Meta

With the app running and a salon connected in mock mode, `node --env-file=.env.local scripts/simulate-whatsapp.mjs --phone-number-id <id> --text "Hi"` sends a correctly signed **simulated** webhook. See [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) for the full walkthrough and for what has and has not been verified against real Meta.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server |
| `npm test` | All automated tests (no external services needed) |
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
