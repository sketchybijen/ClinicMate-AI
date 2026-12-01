import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createDeliveryStore, createJobStore, createProcessorStore, messageChannel } from "@/lib/database/messaging";
import { createEmailDeliveryStore } from "@/lib/database/email";
import { deliverOutboundEmail } from "@/lib/email/delivery";
import { getEmailProvider } from "@/lib/email/client";
import { createReceptionistStore } from "@/lib/database/ai";
import { createReceptionist } from "@/lib/ai/receptionist";
import { getAiProvider } from "@/lib/ai/provider-factory";
import { processInboundMessage, type ReplyGenerator } from "@/lib/conversation/processor";
import { deliverOutboundMessage } from "@/lib/whatsapp/delivery";
import { decryptSecret } from "@/lib/security/crypto";
import { createReminderStore } from "@/lib/database/appointments";
import { processImportBatch } from "@/lib/imports/run";
import { buildReminderText } from "@/lib/appointments/reminder";
import { PermanentJobError, runJobs, type JobHandler, type RunResult } from "./worker";

const messageIdOf = (payload: Record<string, unknown>) => {
  if (typeof payload.message_id !== "string") throw new PermanentJobError("Job payload is missing message_id");
  return payload.message_id;
};

/**
 * Registers what each job type does. The AI engine comes from configuration (AI_MODE=mock|live);
 * tests can pass their own `generateReply`.
 */
export function buildHandlers(options: { generateReply?: ReplyGenerator } = {}): Record<string, JobHandler> {
  const db = createSupabaseAdminClient();
  const deliveryStore = createDeliveryStore(db);
  const processorStore = createProcessorStore(db);
  const generateReply = options.generateReply ?? createReceptionist({ provider: getAiProvider(), store: createReceptionistStore(db) });

  return {
    async process_inbound_message(payload) {
      const result = await processInboundMessage(messageIdOf(payload), { store: processorStore, generateReply });
      if (result.outcome === "missing") throw new PermanentJobError("Inbound message no longer exists");
      return result;
    },
    async send_appointment_reminder(payload) {
      if (typeof payload.reminder_id !== "string") throw new PermanentJobError("Job payload is missing reminder_id");
      const reminders = createReminderStore(db);
      const plan = await reminders.prepare(payload.reminder_id);
      if (plan.action !== "send") return { outcome: "skipped", reason: plan.reason };
      const queued = await reminders.queue(payload.reminder_id, plan.conversation_id, buildReminderText(plan));
      return { outcome: queued.duplicate ? "duplicate" : "queued", channel: plan.channel };
    },
    async import_patients(payload) {
      if (typeof payload.run_id !== "string") throw new PermanentJobError("Job payload is missing run_id");
      const runId = payload.run_id;
      // One batch per job run, then queue the next: a large file never depends on one long request.
      const result = await processImportBatch(db, runId);
      if (!result.done) {
        await db.from("jobs").insert({
          practice_id: result.practiceId, type: "import_patients", payload: { run_id: runId },
          dedupe_key: `import:${runId}:${Date.now()}`,
        });
      }
      return result;
    },
    async send_message(payload, ctx) {
      const messageId = messageIdOf(payload);
      if ((await messageChannel(db, messageId)) === "email") {
        const sent = await deliverOutboundEmail(messageId, { store: createEmailDeliveryStore(db), provider: getEmailProvider() }, ctx);
        if (sent.outcome === "missing") throw new PermanentJobError("Outbound message no longer exists");
        return sent;
      }
      const result = await deliverOutboundMessage(messageId, { store: deliveryStore, decrypt: decryptSecret }, ctx);
      if (result.outcome === "missing") throw new PermanentJobError("Outbound message no longer exists");
      return result;
    },
  };
}

/** Claim and run due jobs (optionally just one). Safe to call concurrently from several places. */
export async function runPendingJobs(opts: { limit?: number; jobId?: string; generateReply?: ReplyGenerator } = {}): Promise<RunResult> {
  return runJobs({
    store: createJobStore(createSupabaseAdminClient()),
    handlers: buildHandlers({ generateReply: opts.generateReply }),
    limit: opts.limit,
    jobId: opts.jobId,
  });
}
