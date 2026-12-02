# WhatsApp manual onboarding — requirement notes and gap analysis

Captured from the manual Cloud API onboarding requirement. Nothing here is built yet; this records
the ask, what already exists, and what is genuinely missing. The requirement asks us to inspect the
existing architecture and not duplicate it, so this is written as a gap analysis rather than a spec.

See also [WHATSAPP_SETUP.md](WHATSAPP_SETUP.md), which documents the current connection flow.

---

## Headline: most of the messaging engine already exists

The requirement reads as a new build, but a large part of it is already in the codebase:

| Requirement | Status | Where |
| --- | --- | --- |
| Send text messages | **Exists** | [client.ts](src/lib/whatsapp/client.ts) — `sendTextMessage`, live + mock providers |
| Receive inbound messages | **Exists** | [webhooks/whatsapp/route.ts](src/app/api/webhooks/whatsapp/route.ts), [ingest.ts](src/lib/whatsapp/ingest.ts), [parse.ts](src/lib/whatsapp/parse.ts) |
| Webhook verification | **Exists** | webhook route (GET challenge) |
| Webhook signature validation | **Exists** | [signature.ts](src/lib/whatsapp/signature.ts) |
| Delivery / read / failure status | **Exists** | [delivery.ts](src/lib/whatsapp/delivery.ts), [status.ts](src/lib/whatsapp/status.ts) |
| Idempotency and retry | **Exists** | `deliverOutboundMessage`, `RetryableDeliveryError` |
| Per-customer API configuration | **Exists** | `whatsapp_accounts`, one row per practice |
| Credentials encrypted at rest | **Exists** | AES-256-GCM, [crypto.ts](src/lib/security/crypto.ts) |
| Credentials never exposed to the client | **Exists** | token columns excluded from the RLS column grants ([rls_and_grants.sql:156](supabase/migrations/20261127000002_rls_and_grants.sql#L156)) |
| Tenant isolation | **Exists** | RLS throughout; `whatsapp_accounts.practice_id` unique |
| 24-hour customer service window | **Exists** | [window.ts](src/lib/whatsapp/window.ts) |
| Opt-in / opt-out / suppression | **Exists** | consent tables in [patients_crm.sql](supabase/migrations/20261201000012_patients_crm.sql) |
| Manual connection entry | **Partly exists** | [whatsapp-connection-form.tsx](src/components/settings/whatsapp-connection-form.tsx); `connected_via = 'manual'` already a value |
| Message template records | **Partly exists** | `message_templates` with `whatsapp_template_name` / `whatsapp_status` ([inbox.sql:80](supabase/migrations/20261203000016_inbox.sql#L80)) |

**So the work is onboarding and administration, not the messaging engine.** That matches the
requirement's own instruction to reuse the foundations — worth saying out loud so we scope it that
way rather than rebuilding.

---

## Conflict to resolve first: Embedded Signup is already built

The requirement says "Do not implement Meta Embedded Signup at this stage." It already is
implemented, and it is the two most recent commits on this branch:

- `ea9a999` Embedded Signup v4 parameters, and record the Tech Provider prerequisite
- `1d88d03` WhatsApp platform setup: Tech Provider solution id, newer Graph version, setup split

Code: [embedded-signup.ts](src/lib/whatsapp/embedded-signup.ts),
[whatsapp-embedded-signup.tsx](src/components/settings/whatsapp-embedded-signup.tsx),
[api/onboarding/whatsapp/embedded/route.ts](src/app/api/onboarding/whatsapp/embedded/route.ts),
migration [20261127000006_embedded_signup.sql](supabase/migrations/20261127000006_embedded_signup.sql).

This needs an explicit decision — I am not going to assume either reading:

- **(a) Keep it, add manual alongside.** `connected_via` already distinguishes `manual` from
  `embedded_signup`, so both paths can coexist and the "future compatibility" requirement is met by
  construction. Lowest-risk, and nothing is thrown away.
- **(b) Hide Embedded Signup behind a flag**, ship manual only, keep the code. Reversible.
- **(c) Remove it.** Only if there is a reason beyond sequencing — it is working committed code, and
  removing it is the one option that creates work rather than saving it.

Recommendation: **(b)** if the concern is that Embedded Signup needs Meta Tech Provider approval we
do not yet have, **(a)** if the concern is only that manual onboarding is missing. Both satisfy
"design so Embedded Signup can be added later" — it already is.

---

## Genuine gaps

### 1. Guided customer onboarding journey — **Missing**

Today there is a single settings form. The requirement is an eight-step journey: instructions →
business details → WABA and Phone Number ID → Meta authorisation status → credentials → webhook
configuration and verification → connection test → activation.

What is needed: step state persisted per practice (so a practice can stop and resume), a current-step
indicator, and per-step validation. The connection test and credential verification already exist
(`verifyCredentials`), so steps 5 and 7 are mostly wiring.

Open:
- Where does it live — `src/app/onboarding/` (currently a single page) or a new section under
  settings? The existing onboarding page is for the practice itself, not WhatsApp specifically.
- Who completes it: the customer, or a ClinicMate admin on their behalf? The requirement asks for
  both surfaces, which implies the same state machine driven from two places.
- Is a half-finished connection allowed to send? Should be no, and `status = 'pending'` already
  models that.

### 2. Onboarding progress state — **Missing**

`whatsapp_accounts.status` is `pending | connected | error | disconnected`. That records the
connection, not progress through an eight-step journey. Needs a step/progress column or a companion
table, plus the timestamps that make "see onboarding progress" answerable.

### 3. Internal cross-tenant admin screen — **Missing, and the biggest design question**

The requirement wants ClinicMate staff to see **all** customer connections. Every existing surface
is tenant-scoped by RLS, and `has_practice_permission` is built around a user belonging to a
practice. A ClinicMate-staff-sees-everything screen is a different kind of actor than anything in
[permissions.ts](src/lib/auth/permissions.ts) — the roles there (`organisation_owner` down to
`admin_staff`) are all *customer* roles.

This is the one item that cannot be built by extending what exists. Needs a decision on:
- How a ClinicMate internal operator is represented and authenticated. A new actor type, not a new
  role on the existing matrix.
- How their access is constrained and recorded. Cross-tenant read of customer connection data must
  be audited per view, not just per change — `audit` already exists and should carry it.
- Whether they can see message **content** or only connection health. Strong recommendation: health,
  status and errors only, never message bodies or patient data. The requirement only asks for
  connection health, errors and test sends, which is satisfiable without content access.
- Whether "test sending and receiving" from the admin screen sends as the customer's number to a
  real patient. It must not be able to; restrict to a staff-nominated test number.

Flagging plainly: this screen is the largest single privacy surface in the product. Worth designing
deliberately rather than as an admin page bolted onto existing queries.

### 4. Template sending via the API — **Missing**

`message_templates` stores `whatsapp_template_name` and an approval status, but
[client.ts](src/lib/whatsapp/client.ts) only implements `sendText`. There is no `sendTemplate`, so
the "approved templates outside the 24-hour window" requirement is currently modelled but not
executable — `window.ts` can tell us the window is closed, and then we have nothing to send.

This is the most valuable functional gap: it is what makes reminders and recalls work at all.

Open: template parameter binding, and whether we sync approval status from Meta or keep it
hand-maintained (`whatsapp_status` is currently hand-set).

### 5. Token expiry and connection-health monitoring — **Missing**

No expiry tracking anywhere in `whatsapp_accounts` or the WhatsApp lib. A customer-owned WABA with a
long-lived token that silently expires is the most likely real-world failure, and today we would
find out when a patient message fails to send.

Needs: an expiry column, a periodic health check against the Graph API, and a surfaced warning
before expiry — in both the customer's settings and the admin screen.

### 6. Audit trail of automated messages — **Verify, likely partly exists**

`messages` records sends and there is an audit module; the requirement wants automated messages
specifically distinguishable and auditable. `messages.purpose` (`service` / `marketing`) exists.
Needs checking against the requirement rather than assuming — noted as a to-verify, not a gap.

### 7. Documentation deliverables — **Partly exists**

[WHATSAPP_SETUP.md](WHATSAPP_SETUP.md) covers the current flow. Needs extending with the manual
journey, and a Meta permissions / production-readiness checklist does not exist yet
([PILOT_CHECKLIST.md](PILOT_CHECKLIST.md) is the pilot, not Meta readiness).

---

## Requirements already satisfied — no work needed

Recording these so they do not get rebuilt:

- No shared ClinicMate token or number: `whatsapp_accounts` is one row per practice with its own
  encrypted token. The architecture already assumes customer-owned WABAs.
- Credentials never in plain text or logs: encrypted column, excluded from browser grants.
- Tenant isolation enforced in the database, not just the server.
- Clinical safeguards — escalation to staff and no diagnoses — are in the AI layer
  ([AI_PROMPTS.md](AI_PROMPTS.md)); worth re-verifying against this requirement but not rebuilding.

## Open questions for you

1. Embedded Signup: keep, flag off, or remove? (Blocks starting — see above.)
2. Who is a "ClinicMate administrator", and may they see message content? (Blocks gap 3.)
3. Priority between the customer journey (gap 1) and the internal admin screen (gap 3)? They are
   independent and the journey is the smaller, lower-risk one.
4. Is template sending (gap 4) in scope now? It is the gap with the most functional value and does
   not depend on any of the onboarding work.
