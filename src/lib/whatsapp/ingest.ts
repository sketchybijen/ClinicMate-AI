import { parseWebhookPayload, type InboundMessageEvent, type StatusEvent } from "./parse";

/**
 * Webhook ingestion: parsed Meta events -> database, one event at a time.
 * Storage is behind an interface so the routing rules (unknown number, disconnected
 * account, duplicates, statuses) are unit-tested without a database.
 */
export interface IngestStore {
  /** Which practice owns this WhatsApp number? Null when we do not know it. */
  findAccount(phoneNumberId: string): Promise<{ practiceId: string; status: string } | null>;
  ingestMessage(practiceId: string, event: InboundMessageEvent, rawEvent: unknown): Promise<{ duplicate: boolean; jobId?: string | null }>;
  recordStatus(practiceId: string, event: StatusEvent, rawEvent: unknown): Promise<{ duplicate: boolean }>;
}

export interface IngestSummary {
  messages: number;
  duplicates: number;
  statuses: number;
  unknownNumber: number;
  disconnected: number;
  jobIds: string[];
}

export async function ingestWebhookPayload(payload: unknown, store: IngestStore): Promise<IngestSummary> {
  const summary: IngestSummary = { messages: 0, duplicates: 0, statuses: 0, unknownNumber: 0, disconnected: 0, jobIds: [] };
  const accounts = new Map<string, { practiceId: string; status: string } | null>();

  for (const event of parseWebhookPayload(payload)) {
    if (!accounts.has(event.phoneNumberId)) accounts.set(event.phoneNumberId, await store.findAccount(event.phoneNumberId));
    const account = accounts.get(event.phoneNumberId);

    // A signed event for a number we do not know: acknowledge it (a non-200 would make
    // Meta retry for days) but store nothing, so one practice can never receive another's data.
    if (!account) { summary.unknownNumber++; continue; }
    if (account.status === "disconnected") { summary.disconnected++; continue; }

    if (event.kind === "message") {
      const r = await store.ingestMessage(account.practiceId, event, event);
      if (r.duplicate) summary.duplicates++;
      else { summary.messages++; if (r.jobId) summary.jobIds.push(r.jobId); }
    } else {
      const r = await store.recordStatus(account.practiceId, event, event);
      if (r.duplicate) summary.duplicates++;
      else summary.statuses++;
    }
  }
  return summary;
}
