#!/usr/bin/env node
/**
 * SIMULATION TOOL. Not Meta. Not WhatsApp.
 *
 * Sends a correctly SIGNED fake webhook to your own running ClinicMate server so you can test
 * the receive path (signature check, dedupe, storage, job queue) without a Meta account.
 * Messages created this way are real database rows but were never sent by a real customer.
 *
 * Usage (server must be running; .env.local must contain WHATSAPP_APP_SECRET):
 *   node --env-file=.env.local scripts/simulate-whatsapp.mjs --phone-number-id 123456789 --text "Hi, how much is a check-up?"
 *
 * Options:
 *   --phone-number-id <id>   required; must match the number connected to a practice
 *   --from <digits>          customer number (default 447912345678)
 *   --name <text>            customer profile name (default "Test Customer")
 *   --text <text>            message text (default "Hello")
 *   --id <wamid>             message id; reuse the same id to test duplicate handling
 *   --status <status>        send a delivery receipt instead (sent|delivered|read|failed); needs --id
 *   --url <url>              server base URL (default http://localhost:3000)
 *   --bad-signature          send with a wrong signature (should be rejected with 401)
 */
import { createHmac, randomUUID } from "node:crypto";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
    return acc;
  }, []),
);

const secret = process.env.WHATSAPP_APP_SECRET;
if (!secret) { console.error("WHATSAPP_APP_SECRET is not set. Run with: node --env-file=.env.local ..."); process.exit(1); }
if (!args["phone-number-id"]) { console.error("--phone-number-id is required"); process.exit(1); }

const phoneNumberId = String(args["phone-number-id"]);
const from = String(args.from ?? "447912345678");
const ts = String(Math.floor(Date.now() / 1000));
const metadata = { display_phone_number: "15550001111", phone_number_id: phoneNumberId };

const value = args.status
  ? { messaging_product: "whatsapp", metadata, statuses: [{ id: String(args.id), status: String(args.status), timestamp: ts, recipient_id: from }] }
  : {
      messaging_product: "whatsapp", metadata,
      contacts: [{ profile: { name: String(args.name ?? "Test Customer") }, wa_id: from }],
      messages: [{ from, id: String(args.id ?? `wamid.SIM.${randomUUID()}`), timestamp: ts, type: "text", text: { body: String(args.text ?? "Hello") } }],
    };

const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "SIMULATED", changes: [{ field: "messages", value }] }] });
const signature = args["bad-signature"] ? "sha256=" + "0".repeat(64) : "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const url = `${args.url ?? "http://localhost:3000"}/api/webhooks/whatsapp`;

console.log(`[SIMULATED] POST ${url}`);
const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Hub-Signature-256": signature }, body });
console.log(`HTTP ${res.status}`, await res.text());
