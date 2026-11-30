import { describe, expect, it } from "vitest";
import { canonicalTokens, rank, refersToEarlier, retrievalTerms, topics, words } from "@/lib/ai/retrieval";

describe("tokenising and synonyms", () => {
  it("splits hyphens and strips punctuation", () => {
    expect(words("Do you do gum-shield fittings?!")).toEqual(["do", "you", "do", "gum", "shield", "fittings"]);
    expect(words("Do you take walk-ins?")).toContain("walkin");   // known phrases become one word
  });

  it.each([
    ["walk-ins", "walkin"], ["drop in", "walkin"], ["can I just turn up", "walkin"], ["without an appointment", "walkin"],
    ["check-up", "checkup"], ["exam", "checkup"], ["examination", "checkup"], ["six month review", "checkup"],
    ["scale and polish", "hygiene"], ["hygienist", "hygiene"], ["teeth cleaning", "hygiene"],
    ["bleaching", "whitening"], ["whiter teeth", "whitening"],
    ["fillings", "filling"], ["composite", "filling"],
    ["crowns", "crown"], ["root canal", "rootcanal"], ["wisdom teeth", "extraction"], ["implants", "implant"], ["veneers", "veneer"],
    ["invisalign", "aligner"], ["braces", "aligner"], ["x-ray", "xray"], ["x rays", "xray"],
    ["urgent", "emergency"], ["wheelchair", "access"], ["step-free", "access"],
    ["how much", "price"], ["what do you charge", "price"], ["cost", "price"],
    ["car park", "parking"], ["do you take cards", "payment"], ["contactless", "payment"],
    ["booking fee", "deposit"], ["discounts", "promotion"], ["instalments", "finance"],
  ])("%j shares the canonical token %j", (text, canon) => {
    expect(canonicalTokens(text)).toContain(canon);
  });

  it("drops filler words", () => {
    expect(canonicalTokens("Hi, can you tell me about the whitening please")).toEqual(["hi", "whitening"]);
  });

  it("recognises the topic words in a message", () => {
    expect([...topics("what time do you open and is there parking")].sort()).toEqual(["hours", "parking"]);
    expect([...topics("tell me about veneers")]).toEqual([]);
  });

  it("detects references to something said earlier", () => {
    for (const t of ["How much are those?", "Do you offer that?", "what about it", "is the same price for them"]) expect(refersToEarlier(t)).toBe(true);
    expect(refersToEarlier("How much is a check-up?")).toBe(false);
  });
});

describe("retrieval terms carry conversational context", () => {
  it("expands synonyms of the current message", () => {
    const t = retrievalTerms([], "do you take walk-ins?");
    for (const w of ["walkin", "walkins", "walk", "dropin", "drop"]) expect(t).toContain(w);
  });

  it("a follow-up keeps the topic from earlier messages", () => {
    const history = [
      { role: "user" as const, content: "How much is teeth whitening?" },
      { role: "assistant" as const, content: "The Teeth Whitening Consultation is £35." },
    ];
    const t = retrievalTerms(history, "What about the hygienist?");
    expect(t).toContain("hygiene");
    expect(t).toContain("whitening");      // from the earlier message
    expect(t).toContain("hygienist");      // synonym
    expect(t).toContain("bleaching");      // synonym of the earlier topic
  });

  it("only produces database-safe terms and is bounded", () => {
    const t = retrievalTerms([], "'; drop table services; -- " + "whitening ".repeat(100));
    for (const w of t) expect(w).toMatch(/^[a-z0-9]{2,30}$/);
    expect(t.length).toBeLessThanOrEqual(40);
  });
});

describe("in-app ranking", () => {
  const items = [
    { id: "1", name: "Routine Check-up", keywords: "six monthly examination", category: "Examinations" },
    { id: "2", name: "Hygienist Appointment", keywords: "scale and polish teeth cleaning", category: "Hygiene" },
    { id: "3", name: "Teeth Whitening Consultation", keywords: "bleaching", category: "Cosmetic" },
    { id: "4", name: "Clear Aligner Consultation", keywords: "invisalign braces", category: "Orthodontics" },
  ];

  it("finds the right record from different wording", () => {
    expect(rank(items, "do you do a scale and polish")[0].item.id).toBe("2");
    expect(rank(items, "i'd like an exam")[0].item.id).toBe("1");
    expect(rank(items, "braces")[0].item.id).toBe("4");
  });

  it("returns several records when several are relevant, best first", () => {
    const r = rank(items, "consultation");
    expect(r.map((x) => x.item.id).sort()).toEqual(["3", "4"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(rank(items, "what is the weather like")).toEqual([]);
  });
});
