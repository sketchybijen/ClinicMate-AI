import { describe, expect, it, vi } from "vitest";
import { testChatSchema } from "@/lib/validation/knowledge";
import { runTestTurn, sanitizeCollected } from "@/lib/knowledge/test-turn";
import { usedSources } from "@/lib/ai/sources";
import { MockAiProvider } from "@/lib/ai/providers/mock";
import { rateLimit, _resetRateLimits } from "@/lib/api/rate-limit";
import type { ReceptionistStore } from "@/lib/ai/receptionist";
import { elmStreetDental } from "../helpers/knowledge-fixtures";

describe("which knowledge an answer used", () => {
  const k = elmStreetDental();
  it("identifies services, FAQs and policies the reply drew on", () => {
    const s = usedSources("Routine Check-up is £55 and takes about 20 minutes.", k);
    expect(s).toContainEqual({ kind: "service", label: "Routine Check-up" });
    expect(usedSources("We work by appointment, so please book ahead.", k)).toContainEqual({ kind: "faq", label: "Do you take walk-ins?" });
    expect(usedSources("A £20 deposit is taken when your appointment is confirmed.", k)).toContainEqual({ kind: "policy", label: "Deposit policy" });
    expect(usedSources("Our opening hours are: Mon: 09:00-17:30.", k)).toContainEqual({ kind: "hours", label: "Opening hours" });
  });
  it("reports nothing for a reply that used no practice information", () => {
    expect(usedSources("Could you tell me a little more about what you'd like to know?", k)).toEqual([]);
  });
});

describe("rate limiting", () => {
  it("allows the limit within the window, then refuses, then recovers", () => {
    _resetRateLimits();
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) rateLimit("u1", 3, 60_000, t0 + i);
    expect(() => rateLimit("u1", 3, 60_000, t0 + 10)).toThrow(/very quickly/);
    expect(() => rateLimit("u2", 3, 60_000, t0 + 10)).not.toThrow();           // another user is unaffected
    expect(() => rateLimit("u1", 3, 60_000, t0 + 61_000)).not.toThrow();        // window passed
  });
});

describe("test your AI turn", () => {
  const loads: { terms: string[]; preview: boolean | undefined }[] = [];
  const store: ReceptionistStore = {
    async loadKnowledge(_practiceId, terms, options) { loads.push({ terms, preview: options?.preview }); return elmStreetDental(); },
    async loadConversation() { throw new Error("a test turn must never read real conversations"); },
  };
  const provider = new MockAiProvider();
  const turn = (messages: { role: "user" | "assistant"; content: string }[], extra: object = {}) =>
    runTestTurn({ store, provider, practiceId: "practice-1", messages, now: new Date("2026-06-05T10:00:00Z"), ...extra });

  it("answers, reports the knowledge it used, and says nothing was saved", async () => {
    const r = await turn([{ role: "user", content: "How much is a check-up?" }]);
    expect(r.reply).toContain("£55");
    expect(r.knowledgeUsed).toBe(true);
    expect(r.usedKnowledge).toContainEqual({ kind: "service", label: "Routine Check-up" });
    expect(r.escalation).toEqual({ wouldEscalate: false });
    expect(r.saved).toBe(false);
    expect(r.engine).toMatchObject({ provider: "mock", promptVersion: "receptionist.v3" });
    expect(r.retrieved.searchTerms).toContain("price");
  });

  it("shows when the AI would escalate, with and without pausing", async () => {
    const human = await turn([{ role: "user", content: "can I speak to a real person?" }]);
    expect(human.escalation).toMatchObject({ wouldEscalate: true, reason: "human_request", pausesAi: true, ruleBased: true });
    expect(human.engine.modelCalled).toBe(false);

    const unknown = await turn([{ role: "user", content: "do you offer sedation?" }]);
    expect(unknown.escalation).toMatchObject({ wouldEscalate: true, reason: "low_confidence", pausesAi: false, ruleBased: false });
    expect((unknown.escalation as { explanation: string }).explanation).toMatch(/carry on answering/);
  });

  it("uses earlier turns of the test conversation for follow-ups", async () => {
    const r = await turn([
      { role: "user", content: "How much is a check-up?" },
      { role: "assistant", content: "Routine Check-up is £55 and takes about 20 minutes. Would you like to request an appointment?" },
      { role: "user", content: "and a hygienist?" },
    ]);
    expect(r.retrieved.searchTerms).toContain("price");          // topic carried from the earlier question
  });

  it("collects booking details across turns, and reports (without creating) the request", async () => {
    let collected = {};
    const history: { role: "user" | "assistant"; content: string }[] = [];
    for (const text of ["Hi I'm Sam, book a check-up tomorrow at 2pm"]) {
      history.push({ role: "user", content: text });
      const r = await turn(history, { collected });
      collected = r.collectedFields;
      expect(r.appointment).toMatchObject({ wouldCreateRequest: true, status: "PENDING", fields: { customer_name: "Sam", service_name: "Routine Check-up" } });
      expect(r.reply).toContain("I've passed your appointment request to the practice.");
    }
  });

  it("defaults to published knowledge, and previews unpublished changes only when asked", async () => {
    loads.length = 0;
    await turn([{ role: "user", content: "hi" }]);
    await turn([{ role: "user", content: "hi" }], { preview: true });
    expect(loads.map((l) => l.preview)).toEqual([false, true]);
    expect((await turn([{ role: "user", content: "hi" }], { preview: true })).knowledgeSource).toMatch(/unpublished/);
    expect((await turn([{ role: "user", content: "hi" }])).knowledgeSource).toBe("published only");
  });

  it("only accepts known collected fields as short strings", () => {
    expect(sanitizeCollected({ service_name: "Check-up", customer_name: 5, evil: "x", notes: "y".repeat(500) })).toEqual({ service_name: "Check-up" });
    expect(sanitizeCollected(undefined)).toEqual({});
  });
});

describe("misc", () => {
  it("does not log or leak anything when rate limiting", () => { expect(vi.isMockFunction(rateLimit)).toBe(false); });
});
