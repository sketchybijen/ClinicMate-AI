import { describe, expect, it, vi } from "vitest";
import { RetryableDeliveryError, deliverOutboundMessage, type DeliveryContext, type DeliveryStore } from "@/lib/whatsapp/delivery";
import { WhatsAppSendError } from "@/lib/whatsapp/client";
import { PermanentJobError, backoffMs, runJobs, type Job, type JobStore } from "@/lib/jobs/worker";
import { processInboundMessage, type InboundContext, type ProcessorStore } from "@/lib/conversation/processor";
import { ingestWebhookPayload, type IngestStore } from "@/lib/whatsapp/ingest";
import { inboundTextPayload, statusPayload } from "../helpers/whatsapp-fixtures";

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------
const NOW = new Date("2026-05-02T12:00:00Z");
const baseCtx = (over: Partial<DeliveryContext> = {}): DeliveryContext => ({
  id: "m1", practiceId: "s1", conversationId: "c1", body: "Hello", status: "queued", waMessageId: null,
  recipient: "447912345678", optedOut: false, lastInboundAt: "2026-05-02T10:00:00Z",
  account: { phoneNumberId: "pn1", tokenEncrypted: "enc" }, ...over,
});

function deliveryHarness(ctx: DeliveryContext | null, send: (i: unknown) => Promise<{ messageId: string }> = async () => ({ messageId: "wamid.X" })) {
  const store: DeliveryStore = {
    getContext: vi.fn(async () => ctx),
    markSent: vi.fn(async () => {}),
    markFailed: vi.fn(async () => {}),
  };
  const sendSpy = vi.fn(send);
  const deps = { store, decrypt: vi.fn(() => "plain-token"), send: sendSpy, now: () => NOW };
  return { store, sendSpy, deps };
}

describe("outbound delivery", () => {
  it("sends with the decrypted token and records the WhatsApp id", async () => {
    const h = deliveryHarness(baseCtx());
    expect(await deliverOutboundMessage("m1", h.deps)).toEqual({ outcome: "sent", waMessageId: "wamid.X" });
    expect(h.sendSpy).toHaveBeenCalledWith({ phoneNumberId: "pn1", accessToken: "plain-token", to: "447912345678", body: "Hello" });
    expect(h.store.markSent).toHaveBeenCalledWith("m1", "wamid.X");
  });

  it("never sends a message twice (job retried after success)", async () => {
    for (const ctx of [baseCtx({ waMessageId: "wamid.OLD" }), baseCtx({ status: "sent" }), baseCtx({ status: "delivered" })]) {
      const h = deliveryHarness(ctx);
      expect((await deliverOutboundMessage("m1", h.deps)).outcome).toBe("already_sent");
      expect(h.sendSpy).not.toHaveBeenCalled();
    }
    const failed = deliveryHarness(baseCtx({ status: "failed" }));
    expect((await deliverOutboundMessage("m1", failed.deps)).outcome).toBe("already_failed");
    expect(failed.sendSpy).not.toHaveBeenCalled();
  });

  it("refuses to send outside the 24-hour window", async () => {
    const h = deliveryHarness(baseCtx({ lastInboundAt: "2026-05-01T11:00:00Z" }));
    const r = await deliverOutboundMessage("m1", h.deps);
    expect(r).toMatchObject({ outcome: "failed" });
    expect((r as { reason: string }).reason).toMatch(/24-hour/);
    expect(h.sendSpy).not.toHaveBeenCalled();
    expect(h.store.markFailed).toHaveBeenCalled();
  });

  it("refuses to send when the customer has no inbound message at all", async () => {
    const h = deliveryHarness(baseCtx({ lastInboundAt: null }));
    expect((await deliverOutboundMessage("m1", h.deps)).outcome).toBe("failed");
    expect(h.sendSpy).not.toHaveBeenCalled();
  });

  it("never messages a customer who opted out", async () => {
    const h = deliveryHarness(baseCtx({ optedOut: true }));
    expect(await deliverOutboundMessage("m1", h.deps)).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/opted out/) });
    expect(h.sendSpy).not.toHaveBeenCalled();
  });

  it("fails clearly when WhatsApp is not connected or the token cannot be decrypted", async () => {
    const none = deliveryHarness(baseCtx({ account: null }));
    expect(await deliverOutboundMessage("m1", none.deps)).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/not connected/) });
    const bad = deliveryHarness(baseCtx());
    bad.deps.decrypt.mockImplementation(() => { throw new Error("bad tag"); });
    expect(await deliverOutboundMessage("m1", bad.deps)).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/credentials/) });
    expect(bad.sendSpy).not.toHaveBeenCalled();
  });

  it("asks for a retry on a retryable Meta error, without marking the message failed", async () => {
    const h = deliveryHarness(baseCtx(), async () => { throw new WhatsAppSendError("rate limited", true, "rate_limit", 130429); });
    await expect(deliverOutboundMessage("m1", h.deps, { isLastAttempt: false })).rejects.toBeInstanceOf(RetryableDeliveryError);
    expect(h.store.markFailed).not.toHaveBeenCalled();
  });

  it("gives up and marks the message failed on the last attempt", async () => {
    const h = deliveryHarness(baseCtx(), async () => { throw new WhatsAppSendError("server down", true, "server", 131000); });
    expect(await deliverOutboundMessage("m1", h.deps, { isLastAttempt: true })).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/gave up/) });
    expect(h.store.markFailed).toHaveBeenCalledOnce();
  });

  it("marks permanent Meta errors failed immediately", async () => {
    const h = deliveryHarness(baseCtx(), async () => { throw new WhatsAppSendError("window", false, "window_closed", 131047); });
    expect((await deliverOutboundMessage("m1", h.deps, { isLastAttempt: false })).outcome).toBe("failed");
  });

  it("lets unexpected errors bubble so the queue records and retries them", async () => {
    const h = deliveryHarness(baseCtx(), async () => { throw new TypeError("bug"); });
    await expect(deliverOutboundMessage("m1", h.deps)).rejects.toThrow("bug");
  });

  it("reports a missing message", async () => {
    expect((await deliverOutboundMessage("nope", deliveryHarness(null).deps)).outcome).toBe("missing");
  });
});

// ---------------------------------------------------------------------------
// Job runner
// ---------------------------------------------------------------------------
const job = (over: Partial<Job> = {}): Job => ({ id: "j1", type: "t", payload: {}, attempts: 1, max_attempts: 5, practice_id: null, ...over });
const jobStore = (jobs: Job[]) => {
  const store = { claim: vi.fn(async () => jobs), complete: vi.fn(async () => {}), fail: vi.fn(async () => {}) } satisfies JobStore;
  return store;
};

describe("job runner", () => {
  it("completes successful jobs", async () => {
    const store = jobStore([job()]);
    const r = await runJobs({ store, handlers: { t: async () => "ok" } });
    expect(r).toEqual({ ran: 1, completed: 1, retried: 0, dead: 0 });
    expect(store.complete).toHaveBeenCalledWith("j1");
  });

  it("retries with exponential backoff and records the error", async () => {
    const store = jobStore([job({ attempts: 3 })]);
    const now = new Date("2026-05-02T12:00:00Z");
    const r = await runJobs({ store, handlers: { t: async () => { throw new Error("temporary"); } }, now: () => now });
    expect(r.retried).toBe(1);
    expect(store.fail).toHaveBeenCalledWith("j1", "temporary", { dead: false, runAt: new Date(now.getTime() + 120_000) });
  });

  it("marks a job dead after the last attempt", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = jobStore([job({ attempts: 5, max_attempts: 5 })]);
    const r = await runJobs({ store, handlers: { t: async () => { throw new Error("still failing"); } } });
    expect(r.dead).toBe(1);
    expect(store.fail).toHaveBeenCalledWith("j1", "still failing", expect.objectContaining({ dead: true }));
  });

  it("does not retry permanent errors or unknown job types", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = jobStore([job({ id: "a" }), job({ id: "b", type: "mystery" })]);
    const r = await runJobs({ store, handlers: { t: async () => { throw new PermanentJobError("no"); } } });
    expect(r.dead).toBe(2);
  });

  it("keeps going when one job fails", async () => {
    const store = jobStore([job({ id: "a" }), job({ id: "b" })]);
    let n = 0;
    const r = await runJobs({ store, handlers: { t: async () => { if (n++ === 0) throw new Error("first fails"); } } });
    expect(r).toMatchObject({ ran: 2, completed: 1, retried: 1 });
  });

  it("passes attempt information to handlers", async () => {
    const seen: unknown[] = [];
    await runJobs({ store: jobStore([job({ attempts: 5, max_attempts: 5 })]), handlers: { t: async (_p, ctx) => { seen.push(ctx); } } });
    expect(seen[0]).toEqual({ attempt: 5, maxAttempts: 5, isLastAttempt: true });
  });

  it("backs off 30s, 60s, 2m... capped at 15 minutes", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(backoffMs(20)).toBe(900_000);
  });
});

// ---------------------------------------------------------------------------
// Inbound processing gate
// ---------------------------------------------------------------------------
const inboundCtx = (over: Partial<InboundContext> = {}): InboundContext => ({
  message: { id: "m1", direction: "inbound", type: "text", body: "hi", practiceId: "s1", conversationId: "c1" },
  conversation: { aiPaused: false }, aiEnabled: true, optedOut: false, alreadyReplied: false, ...over,
});
const procHarness = (ctx: InboundContext | null) => {
  const store: ProcessorStore = { getInboundContext: vi.fn(async () => ctx), queueAiReply: vi.fn(async () => ({ duplicate: false, jobId: "send1" })) };
  const generateReply = vi.fn(async () => ({ body: "Hello!" }));
  return { store, generateReply };
};

describe("inbound message gate", () => {
  it.each([
    ["conversation is paused", { conversation: { aiPaused: true } }, "skipped_paused"],
    ["practice switched AI off", { aiEnabled: false }, "skipped_ai_disabled"],
    ["customer opted out", { optedOut: true }, "skipped_opted_out"],
    ["already answered", { alreadyReplied: true }, "skipped_already_replied"],
  ])("sends no automatic reply when the %s", async (_label, over, outcome) => {
    const h = procHarness(inboundCtx(over as Partial<InboundContext>));
    expect((await processInboundMessage("m1", { store: h.store, generateReply: h.generateReply })).outcome).toBe(outcome);
    expect(h.generateReply).not.toHaveBeenCalled();
    expect(h.store.queueAiReply).not.toHaveBeenCalled();
  });

  it("records a STOP request in the consent ledger and sends nothing, even if the AI is paused or off", async () => {
    for (const over of [{}, { conversation: { aiPaused: true } }, { aiEnabled: false }]) {
      const recordOptOut = vi.fn(async () => {});
      const h = procHarness(inboundCtx({ message: { ...inboundCtx().message, body: "STOP" }, patientId: "pt1", ...over } as Partial<InboundContext>));
      h.store.recordOptOut = recordOptOut;
      expect((await processInboundMessage("m1", { store: h.store, generateReply: h.generateReply })).outcome).toBe("opted_out_recorded");
      expect(recordOptOut).toHaveBeenCalledWith({ practiceId: "s1", patientId: "pt1", messageId: "m1" });
      expect(h.generateReply).not.toHaveBeenCalled();
      expect(h.store.queueAiReply).not.toHaveBeenCalled();
    }
  });

  it("does not treat ordinary sentences as STOP, and does not record twice once opted out", async () => {
    const recordOptOut = vi.fn(async () => {});
    const h = procHarness(inboundCtx({ message: { ...inboundCtx().message, body: "can you stop by tomorrow" }, patientId: "pt1" }));
    h.store.recordOptOut = recordOptOut;
    expect((await processInboundMessage("m1", { store: h.store, generateReply: h.generateReply })).outcome).toBe("reply_queued");
    expect(recordOptOut).not.toHaveBeenCalled();
    const again = procHarness(inboundCtx({ message: { ...inboundCtx().message, body: "STOP" }, patientId: "pt1", optedOut: true }));
    again.store.recordOptOut = recordOptOut;
    expect((await processInboundMessage("m1", { store: again.store, generateReply: again.generateReply })).outcome).toBe("skipped_opted_out");
    expect(recordOptOut).not.toHaveBeenCalled();
  });

  it("does not process outbound messages", async () => {
    const h = procHarness(inboundCtx({ message: { ...inboundCtx().message, direction: "outbound" } }));
    expect((await processInboundMessage("m1", { store: h.store, generateReply: h.generateReply })).outcome).toBe("skipped_not_inbound");
  });

  it("waits for the AI service when none is configured (Phase 2) and sends nothing", async () => {
    const h = procHarness(inboundCtx());
    expect((await processInboundMessage("m1", { store: h.store })).outcome).toBe("awaiting_ai");
    expect(h.store.queueAiReply).not.toHaveBeenCalled();
  });

  it("queues the generated reply tied to the inbound message when everything is allowed", async () => {
    const h = procHarness(inboundCtx());
    expect(await processInboundMessage("m1", { store: h.store, generateReply: h.generateReply })).toEqual({ outcome: "reply_queued", replyJobId: "send1" });
    expect(h.store.queueAiReply).toHaveBeenCalledWith(expect.objectContaining({ inReplyTo: "m1", body: "Hello!", practiceId: "s1", conversationId: "c1" }));
  });

  it("treats a duplicate queue result as already replied", async () => {
    const h = procHarness(inboundCtx());
    (h.store.queueAiReply as ReturnType<typeof vi.fn>).mockResolvedValue({ duplicate: true });
    expect((await processInboundMessage("m1", { store: h.store, generateReply: h.generateReply })).outcome).toBe("skipped_already_replied");
  });

  it("reports a vanished message", async () => {
    expect((await processInboundMessage("m1", { store: procHarness(null).store })).outcome).toBe("missing");
  });
});

// ---------------------------------------------------------------------------
// Webhook routing to practices
// ---------------------------------------------------------------------------
function ingestHarness(accounts: Record<string, { practiceId: string; status: string }>) {
  const store: IngestStore = {
    findAccount: vi.fn(async (id) => accounts[id] ?? null),
    ingestMessage: vi.fn(async () => ({ duplicate: false, jobId: "job1" })),
    recordStatus: vi.fn(async () => ({ duplicate: false })),
  };
  return store;
}

describe("webhook routing", () => {
  it("routes a message to the practice that owns the phone number id", async () => {
    const store = ingestHarness({ "pn-A": { practiceId: "practice-A", status: "connected" }, "pn-B": { practiceId: "practice-B", status: "connected" } });
    await ingestWebhookPayload(inboundTextPayload({ phoneNumberId: "pn-B" }), store);
    expect(store.ingestMessage).toHaveBeenCalledWith("practice-B", expect.objectContaining({ waId: "447912345678" }), expect.anything());
    expect(store.ingestMessage).not.toHaveBeenCalledWith("practice-A", expect.anything(), expect.anything());
  });

  it("acknowledges but stores nothing for an unknown phone number", async () => {
    const store = ingestHarness({});
    const s = await ingestWebhookPayload(inboundTextPayload(), store);
    expect(s).toMatchObject({ unknownNumber: 1, messages: 0 });
    expect(store.ingestMessage).not.toHaveBeenCalled();
  });

  it("ignores events for disconnected accounts", async () => {
    const store = ingestHarness({ "109876543210987": { practiceId: "s", status: "disconnected" } });
    expect((await ingestWebhookPayload(inboundTextPayload(), store)).disconnected).toBe(1);
    expect(store.ingestMessage).not.toHaveBeenCalled();
  });

  it("counts duplicates and statuses, and collects job ids", async () => {
    const store = ingestHarness({ "109876543210987": { practiceId: "s", status: "connected" } });
    (store.ingestMessage as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ duplicate: true });
    expect((await ingestWebhookPayload(inboundTextPayload(), store)).duplicates).toBe(1);
    expect(await ingestWebhookPayload(inboundTextPayload({ wamid: "w2" }), store)).toMatchObject({ messages: 1, jobIds: ["job1"] });
    expect((await ingestWebhookPayload(statusPayload(), store)).statuses).toBe(1);
  });

  it("looks each phone number up only once per payload", async () => {
    const store = ingestHarness({ "109876543210987": { practiceId: "s", status: "connected" } });
    const p = inboundTextPayload({ wamid: "a" });
    p.entry[0].changes[0].value.messages.push({ from: "4479", id: "b", timestamp: "1", type: "text", text: { body: "x" } });
    await ingestWebhookPayload(p, store);
    expect(store.findAccount).toHaveBeenCalledTimes(1);
  });

  it("propagates storage failures so the route can return 500 and Meta retries", async () => {
    const store = ingestHarness({ "109876543210987": { practiceId: "s", status: "connected" } });
    (store.ingestMessage as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("db down"));
    await expect(ingestWebhookPayload(inboundTextPayload(), store)).rejects.toThrow("db down");
  });
});
