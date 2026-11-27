import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createDeliveryStore, createJobStore, createProcessorStore } from "@/lib/database/messaging";
import { processInboundMessage, type ReplyGenerator } from "@/lib/conversation/processor";
import { deliverOutboundMessage } from "@/lib/whatsapp/delivery";
import { decryptSecret } from "@/lib/security/crypto";
import { PermanentJobError, runJobs, type JobHandler, type RunResult } from "./worker";

const messageIdOf = (payload: Record<string, unknown>) => {
  if (typeof payload.message_id !== "string") throw new PermanentJobError("Job payload is missing message_id");
  return payload.message_id;
};

/**
 * Registers what each job type does. Phase 3 passes `generateReply` (the AI service) here;
 * until then inbound messages are stored and gated but not auto-answered.
 */
export function buildHandlers(options: { generateReply?: ReplyGenerator } = {}): Record<string, JobHandler> {
  const db = createSupabaseAdminClient();
  const deliveryStore = createDeliveryStore(db);
  const processorStore = createProcessorStore(db);

  return {
    async process_inbound_message(payload) {
      const result = await processInboundMessage(messageIdOf(payload), { store: processorStore, generateReply: options.generateReply });
      if (result.outcome === "missing") throw new PermanentJobError("Inbound message no longer exists");
      return result;
    },
    async send_message(payload, ctx) {
      const result = await deliverOutboundMessage(messageIdOf(payload), { store: deliveryStore, decrypt: decryptSecret }, ctx);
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
