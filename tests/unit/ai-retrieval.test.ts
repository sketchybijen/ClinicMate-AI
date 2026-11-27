import { describe, expect, it } from "vitest";
import { canonicalTokens, rank, refersToEarlier, retrievalTerms, topics, words } from "@/lib/ai/retrieval";

describe("tokenising and synonyms", () => {
  it("splits hyphens and strips punctuation", () => {
    expect(words("Do you do nail-art?!")).toEqual(["do", "you", "do", "nail", "art"]);
    expect(words("Do you take walk-ins?")).toContain("walkin");   // known phrases become one word
  });

  it.each([
    ["walk-ins", "walkin"], ["drop in", "walkin"], ["can I just turn up", "walkin"], ["without an appointment", "walkin"],
    ["refill", "infill"], ["infills", "infill"], ["top up", "infill"],
    ["mani", "manicure"], ["pedi", "pedicure"], ["eyebrows", "brow"], ["eyelashes", "lash"],
    ["how much", "price"], ["what do you charge", "price"], ["cost", "price"],
    ["car park", "parking"], ["do you take cards", "payment"], ["contactless", "payment"],
    ["booking fee", "deposit"], ["discounts", "promotion"],
  ])("%j shares the canonical token %j", (text, canon) => {
    expect(canonicalTokens(text)).toContain(canon);
  });

  it("drops filler words", () => {
    expect(canonicalTokens("Hi, can you tell me about the lashes please")).toEqual(["hi", "lash"]);
  });

  it("recognises the topic words in a message", () => {
    expect([...topics("what time do you open and is there parking")].sort()).toEqual(["hours", "parking"]);
    expect([...topics("tell me about lash lifts")]).toEqual([]);
  });

  it("detects references to something said earlier", () => {
    for (const t of ["How much are those?", "Do you offer that?", "what about it", "is the same price for them"]) expect(refersToEarlier(t)).toBe(true);
    expect(refersToEarlier("How much is a gel manicure?")).toBe(false);
  });
});

describe("retrieval terms carry conversational context", () => {
  it("expands synonyms of the current message", () => {
    const t = retrievalTerms([], "do you take walk-ins?");
    for (const w of ["walkin", "walkins", "walk", "dropin", "drop"]) expect(t).toContain(w);
  });

  it("a follow-up keeps the topic from earlier messages", () => {
    const history = [
      { role: "user" as const, content: "How much are lash extensions?" },
      { role: "assistant" as const, content: "Classic Lash Extensions are £60." },
    ];
    const t = retrievalTerms(history, "What about infills?");
    expect(t).toContain("infill");
    expect(t).toContain("lash");           // from the earlier message
    expect(t).toContain("refill");         // synonym
  });

  it("only produces database-safe terms and is bounded", () => {
    const t = retrievalTerms([], "'; drop table services; -- " + "lash ".repeat(100));
    for (const w of t) expect(w).toMatch(/^[a-z0-9]{2,30}$/);
    expect(t.length).toBeLessThanOrEqual(40);
  });
});

describe("in-app ranking", () => {
  const items = [
    { id: "1", name: "Classic Lash Extensions", keywords: "eyelash extensions", category: "Lashes" },
    { id: "2", name: "Lash Infills", keywords: "refill fill top up", category: "Lashes" },
    { id: "3", name: "Gel Manicure", keywords: "mani", category: "Nails" },
    { id: "4", name: "Brow Shape & Tint", keywords: "eyebrow", category: "Brows" },
  ];

  it("finds the right record from different wording", () => {
    expect(rank(items, "do you do refills")[0].item.id).toBe("2");
    expect(rank(items, "i'd like a mani")[0].item.id).toBe("3");
    expect(rank(items, "eyebrows")[0].item.id).toBe("4");
  });

  it("returns several records when several are relevant, best first", () => {
    const r = rank(items, "lashes");
    expect(r.map((x) => x.item.id).sort()).toEqual(["1", "2"]);
  });

  it("returns nothing when nothing matches", () => {
    expect(rank(items, "what is the weather like")).toEqual([]);
  });
});
