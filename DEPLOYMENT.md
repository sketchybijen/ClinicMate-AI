# Deployment

## 1. Supabase

1. Create a project at supabase.com. Pick the region closest to your salons (e.g. London).
2. Project Settings → API: copy the URL, anon key and service-role key.
3. Apply the schema:
   ```
   npx supabase login
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push
   ```
4. Authentication → URL Configuration: set Site URL to your production URL and add `https://<your-domain>/auth/callback` to Redirect URLs (also `http://localhost:3000/auth/callback` for local work).
5. Authentication → Providers → Email: keep "Confirm email" on for production.
6. Authentication → Rate limits and password rules: require at least 8 characters.

## 2. Vercel

1. Push this repository to GitHub and import it in Vercel (framework: Next.js).
2. Add the environment variables from `.env.example` for Production (and Preview if you use it). Mark all non-`NEXT_PUBLIC_` values as server-side only (the default).
3. Generate secrets:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # WHATSAPP_TOKEN_ENCRYPTION_KEY
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"      # WHATSAPP_VERIFY_TOKEN, CRON_SECRET
   ```
4. Deploy. Check `https://<your-domain>/api/health` returns `database: "ok"`.
5. Cron: `vercel.json` schedules a daily job sweep and the daily retention purge. Set `CRON_SECRET`; Vercel sends it automatically. Per-minute schedules need the Pro plan; on Hobby, normal processing still runs immediately after each webhook, and cron is only the safety net.

## 2b. Meta webhook

Set the callback URL to `https://<your-domain>/api/webhooks/whatsapp` and the verify token to your `WHATSAPP_VERIFY_TOKEN`. Run `GET /api/health` and confirm the app is up first. See WHATSAPP_SETUP.md.

## 3. Back up the encryption key

If `WHATSAPP_TOKEN_ENCRYPTION_KEY` is lost, stored WhatsApp tokens cannot be decrypted and each salon must reconnect. Keep a copy in a password manager.

## Status

Not yet deployed. Phases 1-2 have been built and tested locally only.
