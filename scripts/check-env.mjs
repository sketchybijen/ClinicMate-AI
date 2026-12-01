#!/usr/bin/env node
/**
 * Reports which environment variables are set and what each mode still needs.
 * Prints NAMES and set/missing only. It never prints a value.
 *
 *   npm run check:env
 */
const env = process.env;
const has = (k) => Boolean(env[k] && env[k].trim());

const keyOk = (() => {
  if (!has("WHATSAPP_TOKEN_ENCRYPTION_KEY")) return false;
  try { return Buffer.from(env.WHATSAPP_TOKEN_ENCRYPTION_KEY, "base64").length === 32; } catch { return false; }
})();

const groups = [
  { title: "Core (needed to run at all)", vars: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_APP_URL"], required: true },
  { title: "WhatsApp: needed for local testing with the simulator (mock mode)", vars: ["WHATSAPP_APP_SECRET", "WHATSAPP_TOKEN_ENCRYPTION_KEY", "CRON_SECRET"], required: true },
  { title: "WhatsApp: additionally needed to receive real messages from Meta", vars: ["WHATSAPP_VERIFY_TOKEN"], required: false, liveOnly: "whatsapp" },
  { title: "AI: needed for live AI answers (OpenAI)", vars: ["OPENAI_API_KEY"], required: false, liveOnly: "ai" },
  { title: "One-click WhatsApp connect (Meta Embedded Signup), optional", vars: ["NEXT_PUBLIC_META_APP_ID", "NEXT_PUBLIC_META_CONFIG_ID", "NEXT_PUBLIC_META_SOLUTION_ID"], required: false },
  { title: "Email notifications (Resend), not used yet", vars: ["RESEND_API_KEY", "EMAIL_FROM"], required: false },
];

const waMode = env.WHATSAPP_MODE === "live" ? "live" : "mock";
const aiMode = env.AI_MODE === "live" ? "live" : "mock";
const mark = (ok) => (ok ? "set    " : "MISSING");

console.log(`\nWHATSAPP_MODE = ${waMode}${waMode === "mock" ? "   (simulated: nothing is sent to Meta)" : "   (REAL WhatsApp)"}`);
console.log(`AI_MODE       = ${aiMode}${aiMode === "mock" ? "   (offline rule-based stand-in, not a language model)" : "   (OpenAI)"}\n`);

const missing = { core: [], live: [] };
for (const g of groups) {
  console.log(g.title);
  for (const v of g.vars) {
    const ok = has(v);
    console.log(`  ${mark(ok)}  ${v}`);
    if (!ok && g.required) missing.core.push(v);
    if (!ok && g.liveOnly === "whatsapp") missing.live.push(v);
    if (!ok && g.liveOnly === "ai") missing.live.push(v);
  }
  console.log("");
}
if (has("WHATSAPP_TOKEN_ENCRYPTION_KEY") && !keyOk) {
  console.log("PROBLEM  WHATSAPP_TOKEN_ENCRYPTION_KEY must be 32 random bytes, base64 encoded.");
  console.log("         node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"\n");
  missing.core.push("WHATSAPP_TOKEN_ENCRYPTION_KEY (invalid)");
}

console.log("Result");
console.log(`  Local testing with the simulator : ${missing.core.length === 0 ? "READY" : "NOT ready, missing: " + missing.core.join(", ")}`);
const liveWa = missing.core.length === 0 && has("WHATSAPP_VERIFY_TOKEN");
console.log(`  Real WhatsApp (needs a Meta app) : ${liveWa ? "config present; set WHATSAPP_MODE=live and follow WHATSAPP_SETUP.md" : "not ready, missing: " + ["WHATSAPP_VERIFY_TOKEN", ...missing.core].filter((v) => !has(v.split(" ")[0])).join(", ")}`);
console.log(`  Live AI                          : ${has("OPENAI_API_KEY") ? "OPENAI_API_KEY present; set AI_MODE=live" : "not ready, missing: OPENAI_API_KEY"}`);
if (waMode === "live" && aiMode === "mock") console.log("\nNOTE  WhatsApp is live but AI_MODE is mock: real customers would get the offline stand-in. Set AI_MODE=live.");
if (waMode === "live" && !has("WHATSAPP_VERIFY_TOKEN")) console.log("\nWARNING  WHATSAPP_MODE=live but WHATSAPP_VERIFY_TOKEN is missing: Meta's webhook check will fail.");
console.log("");
process.exit(missing.core.length === 0 ? 0 : 1);
