import { z } from "zod";
import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ensureSimulatorAccount, knowledgeCounts, loadSimulatorState, recentJobProblems, resetSimulatedCustomer, seedSampleKnowledge } from "@/lib/database/simulator";
import { runPendingJobs } from "@/lib/jobs/run";
import { aiMode } from "@/lib/ai/provider-factory";
import { whatsappMode } from "@/lib/whatsapp/client";
import { signWebhookBody } from "@/lib/whatsapp/signature";
import { DEFAULT_SIM_NUMBER, buildSimulatedInbound } from "@/lib/whatsapp/simulate";
import { POST as webhook } from "@/app/api/webhooks/whatsapp/route";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Local WhatsApp SIMULATOR API. Exists ONLY while WHATSAPP_MODE=mock: in live mode every method
 * answers 404, so it can never be used against real patients or real WhatsApp.
 *
 * POST builds a fake patient message, signs it with the real app secret and sends it to the real
 * webhook handler, so signature checking, dedupe, storage, the job queue, the AI receptionist and
 * delivery all run for real (delivery goes to the mock WhatsApp provider).
 */
const simNumber = z.string().regex(/^447700900\d{3}$/, "Use a test number from 447700900000 to 447700900999");

async function context() {
  if (whatsappMode() !== "mock") throw notFound();
  const ctx = await requirePracticeContext({ permission: "knowledge.publish" });
  return { ...ctx, db: createSupabaseAdminClient() };
}

const engine = () => ({ whatsapp: whatsappMode(), ai: aiMode() });

export async function GET(req: Request) {
  try {
    const { practiceId, db } = await context();
    const wa = simNumber.parse(new URL(req.url).searchParams.get("from") ?? DEFAULT_SIM_NUMBER);
    return ok({ ...(await loadSimulatorState(db, practiceId, wa)), engine: engine(), knowledge: await knowledgeCounts(db, practiceId) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** PUT loads sample services, FAQs and policies, only into a practice that has none (never overwrites real data). */
export async function PUT() {
  try {
    const { practiceId, db } = await context();
    const result = await seedSampleKnowledge(db, practiceId);
    return ok({ ...result, knowledge: await knowledgeCounts(db, practiceId) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

const sendSchema = z.object({ text: z.string().trim().min(1, "Type a message").max(1000), from: simNumber.optional() });

export async function POST(req: Request) {
  try {
    const { practiceId, db } = await context();
    const { text, from = DEFAULT_SIM_NUMBER } = sendSchema.parse(await readJson(req));

    const secret = process.env.WHATSAPP_APP_SECRET;
    if (!secret) throw new ApiError(400, "not_configured", "Set WHATSAPP_APP_SECRET in .env.local first (see .env.example).");

    const startedAt = new Date(Date.now() - 1000);
    const phoneNumberId = await ensureSimulatorAccount(db, practiceId);
    const raw = JSON.stringify(buildSimulatedInbound({ phoneNumberId, from, text }));
    const res = await webhook(new Request("http://localhost/api/webhooks/whatsapp", {
      method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": signWebhookBody(raw, secret) },
    }));
    if (!res.ok) throw new ApiError(502, "simulator_failed", `The webhook rejected the simulated message (HTTP ${res.status}). Have migrations 5 and 7 been applied?`);

    // Process the queue now so the reply is ready when we return (the real webhook does this after responding).
    for (let i = 0; i < 6; i++) { if ((await runPendingJobs({ limit: 10 })).ran === 0) break; }

    // A failed background job means no reply was produced. Say so instead of showing a silent chat.
    const warnings = await recentJobProblems(db, practiceId, startedAt);
    return ok({ ...(await loadSimulatorState(db, practiceId, from)), engine: engine(), warnings }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function DELETE(req: Request) {
  try {
    const { practiceId, db } = await context();
    const wa = simNumber.parse(new URL(req.url).searchParams.get("from") ?? DEFAULT_SIM_NUMBER);
    await resetSimulatedCustomer(db, practiceId, wa);
    return ok({ reset: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
