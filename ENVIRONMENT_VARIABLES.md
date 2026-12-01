# Environment Variables

Copy `.env.example` to `.env.local` for development. Never commit real values. Only `NEXT_PUBLIC_*` variables are sent to the browser. `npm run check:env` reports which are set (never their values).

| Variable | Required | Scope | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Browser + server | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Yes | Browser + server | Anon key; safe to expose because RLS and column grants protect data |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes | **Server only** | Bypasses RLS. Used by webhooks, jobs, the AI pipeline. Never prefix with `NEXT_PUBLIC_`; rotate on any suspected exposure |
| `NEXT_PUBLIC_APP_URL` | Yes | Both | Public URL (auth redirects, webhook URL shown in settings). No trailing slash |
| `WHATSAPP_APP_SECRET` | Live WhatsApp | Server | Verifies `X-Hub-Signature-256` |
| `WHATSAPP_VERIFY_TOKEN` | Live WhatsApp | Server | Webhook handshake token |
| `WHATSAPP_GRAPH_VERSION` | No | Server | Graph API version (default v27.0, the version Meta's current Embedded Signup docs specify) |
| `WHATSAPP_TOKEN_ENCRYPTION_KEY` | Yes if connecting WhatsApp | Server | 32 random bytes, base64. Encrypts stored tokens. **Back it up** |
| `NEXT_PUBLIC_META_APP_ID`, `NEXT_PUBLIC_META_CONFIG_ID` | Optional | Browser | One-click Embedded Signup; needs Meta Tech Provider approval and `WHATSAPP_MODE=live` |
| `NEXT_PUBLIC_META_SOLUTION_ID` | Optional | Browser | Tech Provider solution id, sent in Meta's pop-up. Needed if your configuration is a Tech Provider one |
| `WHATSAPP_MODE` | No | Server | `mock` (default; nothing sent) or `live` |
| `OPENAI_API_KEY` | Live AI | Server | OpenAI key. Use an account/project with no-training, zero-retention terms (DATA_PROTECTION.md) |
| `OPENAI_MODEL` | No | Server | Model id (check the current default in `.env.example`) |
| `AI_MODE` | No | Server | `mock` (default, offline) or `live` |
| `RESEND_API_KEY` | Live email | Server | Resend API key (sending and domain checks) |
| `EMAIL_MODE` | No | Server | `mock` (default; nothing sent) or `live` |
| `EMAIL_WEBHOOK_SECRET` | Live email | Server | Svix signing secret (`whsec_...`) for `POST /api/webhooks/email`. Without it the webhook refuses everything |
| `EMAIL_INBOUND_DOMAIN` | Live email | Server | Domain that receives patient mail; each practice's address is `<inbound token>@<domain>` |
| `EMAIL_FROM` | No | Server | Default sender for system notifications (patient replies use the practice's own address) |
| `STORAGE_MODE` | No | Server | `mock` (default; no files stored) or `live`. Live needs a **private** Supabase Storage bucket named `patient-documents` |
| `CRON_SECRET` | Production | Server | Bearer token for `/api/cron/*` |
| `SENTRY_DSN` | Optional | Server | Error reporting. If enabled, scrub PII |

Generate secrets:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # WHATSAPP_TOKEN_ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"      # WHATSAPP_VERIFY_TOKEN, CRON_SECRET
```

**Development safety:** use a dedicated development Supabase project containing synthetic data only. Do not place production or patient-data credentials in `.env.local` on a machine used with AI coding assistants; keep `WHATSAPP_MODE=mock` and `AI_MODE=mock` unless deliberately testing a live integration with synthetic contacts.
