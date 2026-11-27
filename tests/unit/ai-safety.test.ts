import { describe, expect, it } from "vitest";
import { APPOINTMENT_SUBMITTED, FALLBACK_REPLY, HANDOFF_REPLIES, detectHandoff, validateReply } from "@/lib/ai/safety";
import { formatMoney, formatOpeningHours, renderKnowledge } from "@/lib/ai/knowledge";
import { glowNails, otherSalon } from "../helpers/knowledge-fixtures";

describe("handover detection (before the model)", () => {
  it.each([
    ["I'd like to speak to a person", "human_request"],
    ["can I talk to someone please", "human_request"],
    ["Is there a real person I can chat to?", "human_request"],
    ["please call me back", "human_request"],
    ["get me the manager", "human_request"],
    ["I want to make a complaint", "complaint"],
    ["I'm really unhappy with my nails", "complaint"],
    ["That was the worst experience, it's ruined", "complaint"],
    ["This is unacceptable", "complaint"],
    ["I want a refund", "refund"],
    ["can I get my money back", "refund"],
    ["I've had an allergic reaction to the gel", "allergy_or_reaction"],
    ["my eyes are swollen after the lash set", "allergy_or_reaction"],
    ["I have a rash since yesterday", "allergy_or_reaction"],
    ["I think it's infected", "allergy_or_reaction"],
    ["do you use anything I might be allergic to?", "allergy_or_reaction"],
    ["I need to cancel my appointment", "change_or_cancel"],
    ["Can I reschedule?", "change_or_cancel"],
    ["can I move my booking to friday", "change_or_cancel"],
    ["sorry I can't make it tomorrow", "change_or_cancel"],
  ])("%j -> %s", (text, reason) => { expect(detectHandoff(text)?.reason).toBe(reason); });

  it("prefers the safety-critical reason when several match", () => {
    expect(detectHandoff("I had a reaction and want a refund")?.reason).toBe("allergy_or_reaction");
    expect(detectHandoff("I want a refund, I'm unhappy")?.reason).toBe("refund");
  });

  it.each([
    "How much is a gel manicure?", "Hi there", "Do you have any appointments on Friday?", "What are your opening hours?",
    "What's your cancellation policy?", "Do you take walk-ins?", "Where are you located?", "I'd like to book a brow tint for next week",
    "Is parking available?", "My name is Sam", "2pm please", "Do you do burnt orange nails?",
  ])("does not trigger on routine message %j", (text) => { expect(detectHandoff(text)).toBeNull(); });

  it("has safe fixed wording for every reason, with no medical advice and no booking claims", () => {
    for (const text of Object.values(HANDOFF_REPLIES)) {
      expect(validateReply(text, glowNails())).toEqual({ ok: true });
      expect(text).not.toMatch(/doctor|medical|safe|diagnos/i);
    }
  });
});

describe("reply validation (after the model)", () => {
  const k = glowNails();
  const bad = (reply: string) => validateReply(reply, k);

  it("accepts correct prices (also 'from' prices and with pence)", () => {
    expect(bad("A Gel Manicure is £35 and takes 45 minutes.")).toEqual({ ok: true });
    expect(bad("Acrylic Full Set is from £45.00.")).toEqual({ ok: true });
    expect(bad("The brow shape and tint is £18.")).toEqual({ ok: true });
  });

  it("rejects an invented or wrong price", () => {
    expect(bad("A Gel Manicure is £30.")).toMatchObject({ ok: false });
    expect(bad("We charge $99 for that")).toMatchObject({ ok: false });
    expect(bad("It's £35 or £40 depending")).toMatchObject({ ok: false });
  });

  it.each([
    "Your appointment is confirmed for Friday at 2pm.",
    "Great, you're booked in for Friday!",
    "You're all set, see you on Friday.",
    "I've booked you in.",
    "Booking complete.",
    "That's locked in for you.",
    "Done! Booked.",
    "Your slot is secured.",
  ])("rejects claiming a booking: %j", (reply) => { expect(bad(reply)).toMatchObject({ ok: false, reason: expect.stringMatching(/booking|confirmation/) }); });

  it("allows talking about the team confirming later (the approved wording)", () => {
    expect(bad(APPOINTMENT_SUBMITTED)).toEqual({ ok: true });
    expect(bad("The team will confirm availability with you.")).toEqual({ ok: true });
    expect(bad("Nothing is booked until the team confirms.")).toMatchObject({ ok: false }); // errs on the side of caution
    expect(bad("You are not booked yet, the team will be in touch.")).toEqual({ ok: true });
    expect(bad("I can't check availability, but I can pass a request to the team.")).toEqual({ ok: true });
  });

  it.each([
    "Yes, we have a slot at 2pm on Friday.",
    "There is availability on Saturday morning.",
    "We're free on Thursday at 4.",
    "Yes we can fit you in tomorrow.",
    "Sorry, we're fully booked that week.",
  ])("rejects inventing availability: %j", (reply) => { expect(bad(reply)).toMatchObject({ ok: false, reason: "claims availability" }); });

  it.each([
    "You should see a doctor about that.",
    "I recommend you see a specialist.",
    "That treatment is safe for you if you're pregnant.",
    "That sounds like an infection, I diagnose a reaction.",
  ])("rejects medical or suitability advice: %j", (reply) => { expect(bad(reply)).toMatchObject({ ok: false }); });

  it("allows the salon's own policy and FAQ wording verbatim, even with amounts and the word 'confirmed'", () => {
    expect(bad("A £10 deposit is taken when your appointment is confirmed.")).toEqual({ ok: true });
    expect(bad("Please give 24 hours' notice. Late cancellations may be charged 50%.")).toEqual({ ok: true });
    expect(bad("Yes, subject to availability, but booking ahead is best.")).toEqual({ ok: true });
  });

  it("still checks what the model adds around quoted salon text, and paraphrases of it", () => {
    expect(bad("A £10 deposit is taken when your appointment is confirmed. Yes, we have a slot on Friday.")).toMatchObject({ ok: false, reason: "claims availability" });
    expect(bad("A £10 deposit is taken when your appointment is confirmed. Your appointment is confirmed too.")).toMatchObject({ ok: false });
    expect(bad("A £25 deposit is taken when your appointment is confirmed.")).toMatchObject({ ok: false });   // altered amount is not quoted text
    expect(bad("The Gel Manicure is £10.")).toMatchObject({ ok: false });   // £10 appears in the deposit policy, but not as this service's price
  });

  it("rejects empty and over-long replies", () => {
    expect(bad("  ")).toMatchObject({ ok: false });
    expect(bad("a".repeat(1001))).toMatchObject({ ok: false });
  });

  it("the fallback reply passes its own validation", () => {
    expect(validateReply(FALLBACK_REPLY, k)).toEqual({ ok: true });
  });
});

describe("knowledge rendering", () => {
  it("formats money consistently", () => {
    expect(formatMoney(3500, "GBP")).toBe("£35");
    expect(formatMoney(3550, "GBP")).toBe("£35.50");
    expect(formatMoney(1200, "USD")).toBe("$12");
    expect(formatMoney(1200, "CHF")).toBe("CHF 12");
  });

  it("omits days with no information instead of assuming they are closed", () => {
    expect(formatOpeningHours({ mon: { open: "09:00", close: "17:00" } })).toBe("Mon: 09:00-17:00");
    expect(formatOpeningHours({})).toBeNull();
    expect(formatOpeningHours(glowNails().salon.openingHours)).toContain("Sun: closed");
  });

  it("includes only the given salon's data, prices and policies", () => {
    const a = renderKnowledge(glowNails());
    const b = renderKnowledge(otherSalon());
    expect(a).toContain("Gel Manicure [Nails]: £35");
    expect(a).toContain("Acrylic Full Set [Nails]: from £45");
    expect(a).toContain("price not listed");
    expect(a).toContain("24 hours' notice");
    expect(a).not.toContain("Lash Lounge");
    expect(a).not.toContain("Classic Lash Extensions");
    expect(b).toContain("Classic Lash Extensions [Lashes]: £60");
    expect(b).not.toContain("Gel Manicure");
    expect(b).not.toContain("Glow Nails");
  });
});
