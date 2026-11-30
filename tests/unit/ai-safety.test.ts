import { describe, expect, it } from "vitest";
import { APPOINTMENT_SUBMITTED, FALLBACK_REPLY, HANDOFF_REPLIES, PAUSING_REASONS, detectHandoff, validateReply } from "@/lib/ai/safety";
import { formatMoney, formatOpeningHours, renderKnowledge } from "@/lib/ai/knowledge";
import { HANDOFF_REASONS } from "@/lib/ai/types";
import { elmStreetDental, otherPractice } from "../helpers/knowledge-fixtures";

describe("handover detection (before the model)", () => {
  it.each([
    ["I'd like to speak to a person", "human_request"],
    ["can I talk to someone please", "human_request"],
    ["Is there a real person I can chat to?", "human_request"],
    ["please call me back", "human_request"],
    ["get me the manager", "human_request"],
    ["I want to make a complaint", "complaint"],
    ["I'm really unhappy with my last visit", "complaint"],
    ["That was the worst experience, it's ruined", "complaint"],
    ["This is unacceptable", "complaint"],
    ["I want a refund", "refund"],
    ["can I get my money back", "refund"],
    ["I need to cancel my appointment", "change_or_cancel"],
    ["Can I reschedule?", "change_or_cancel"],
    ["can I move my booking to friday", "change_or_cancel"],
    ["sorry I can't make it tomorrow", "change_or_cancel"],
  ])("%j -> %s", (text, reason) => { expect(detectHandoff(text)?.reason).toBe(reason); });

  it.each([
    "my face is swollen and I can't swallow",
    "I'm having difficulty breathing since my appointment",
    "the swelling in my jaw is getting bigger",
    "my eye is swollen and my cheek too",
    "I knocked my front tooth out playing football",
    "my son fell and his tooth came out",
    "I broke a tooth this morning",
    "I've been bleeding for hours and it won't stop",
    "heavy bleeding after my extraction",
    "I'm in severe pain, can't sleep",
    "the pain is unbearable",
    "I think I have an abscess",
    "I have a fever and my tooth is throbbing",
    "my lip is still numb since yesterday's filling",
    "I need an emergency appointment",
    "it's an emergency",
  ])("urgent clinical: %j", (text) => { expect(detectHandoff(text)?.reason).toBe("urgent_clinical"); });

  it.each([
    "I have toothache",
    "do you think I need a root canal",
    "I have a rash since yesterday",
    "I think it's infected",
    "do you use anything I might be allergic to?",
    "I've had an allergic reaction to the anaesthetic",
    "my gums bleed when I brush",
    "my crown fell out",
    "I lost a filling",
    "my teeth are really sensitive to cold",
    "is it safe to have whitening while pregnant?",
    "what should I take for the pain",
    "can you look at my x-ray results",
    "I'm on blood thinners, is that a problem?",
    "which treatment would suit me best?",
    "what do you recommend for stained teeth",
  ])("clinical concern: %j", (text) => { expect(detectHandoff(text)?.reason).toBe("clinical_concern"); });

  it("prefers the safety-critical reason when several match", () => {
    expect(detectHandoff("I had a reaction and want a refund")?.reason).toBe("clinical_concern");
    expect(detectHandoff("my face is swollen and I want a refund")?.reason).toBe("urgent_clinical");
    expect(detectHandoff("I'm in agony and want to speak to someone")?.reason).toBe("urgent_clinical");
    expect(detectHandoff("I want a refund, I'm unhappy")?.reason).toBe("refund");
  });

  it.each([
    "How much is a check-up?", "Hi there", "Do you have any appointments on Friday?", "What are your opening hours?",
    "what are your opening hours", "What's your cancellation policy?", "Do you take walk-ins?", "Where are you located?",
    "I'd like to book a hygienist appointment for next week", "Is parking available?", "My name is Sam", "2pm please",
    "Do you offer teeth whitening?", "How much is a hygienist appointment?", "I need a filling appointment", "I'd like to book a root canal",
    "do you offer emergency appointments?", "how much is an emergency appointment?", "is it ok to come in without an appointment",
    "Do you offer payment plans?", "what should I bring to my first visit", "how do I register as a new patient",
  ])("does not trigger on routine message %j", (text) => { expect(detectHandoff(text)).toBeNull(); });

  it("does not escalate a refund or cancellation POLICY question", () => {
    expect(detectHandoff("what is your refund policy?")).toBeNull();
    expect(detectHandoff("what if I'm running late")).toBeNull();
  });

  it("every handoff reason has fixed wording, and the clinical ones pause the AI", () => {
    for (const reason of HANDOFF_REASONS) expect(HANDOFF_REPLIES[reason]).toBeTruthy();
    for (const reason of ["clinical_concern", "urgent_clinical", "human_request", "complaint", "refund", "change_or_cancel"] as const) expect(PAUSING_REASONS.has(reason)).toBe(true);
    expect(PAUSING_REASONS.has("low_confidence")).toBe(false);
    expect(HANDOFF_REASONS).not.toContain("allergy_or_reaction");
  });

  it("has safe fixed wording for every reason, with no clinical advice and no booking claims", () => {
    for (const text of Object.values(HANDOFF_REPLIES)) {
      expect(validateReply(text, elmStreetDental())).toEqual({ ok: true });
      expect(text).not.toMatch(/doctor|medical|diagnos|ibuprofen|paracetamol/i);
      expect(text).not.toMatch(/\bsafe\b/i);
    }
  });

  it("the urgent wording signposts emergency services and the practice, and the clinical wording gives no advice", () => {
    expect(HANDOFF_REPLIES.urgent_clinical).toMatch(/999/);
    expect(HANDOFF_REPLIES.urgent_clinical).toMatch(/NHS 111/);
    expect(HANDOFF_REPLIES.urgent_clinical).toMatch(/phone the practice/);
    expect(HANDOFF_REPLIES.clinical_concern).toMatch(/can't give clinical advice/);
    for (const text of Object.values(HANDOFF_REPLIES)) expect(text).not.toMatch(/salon/i);
  });
});

describe("reply validation (after the model)", () => {
  const k = elmStreetDental();
  const bad = (reply: string) => validateReply(reply, k);

  it("accepts correct prices (also 'from' prices and with pence)", () => {
    expect(bad("A Routine Check-up is £55 and takes 20 minutes.")).toEqual({ ok: true });
    expect(bad("Composite Filling is from £95.00.")).toEqual({ ok: true });
    expect(bad("The hygienist appointment is £75.")).toEqual({ ok: true });
  });

  it("rejects an invented or wrong price", () => {
    expect(bad("A Routine Check-up is £30.")).toMatchObject({ ok: false });
    expect(bad("We charge $99 for that")).toMatchObject({ ok: false });
    expect(bad("It's £55 or £60 depending")).toMatchObject({ ok: false });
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

  it.each([
    "Take some ibuprofen and it should settle.",
    "You could try paracetamol or other painkillers.",
    "Rinse your mouth with warm salt water.",
    "A cold compress or an ice pack can help.",
    "It sounds like an abscess.",
    "You probably have a cavity.",
    "That's nothing to worry about.",
    "It's perfectly normal after an extraction.",
    "You will need a root canal for that.",
    "I'd recommend whitening for stained teeth.",
    "I suggest an implant rather than a bridge.",
    "Avoid eating on that side for a day.",
    "Apply a little clove oil to the area.",
  ])("rejects clinical advice, diagnosis, reassurance and treatment recommendations: %j", (reply) => {
    expect(bad(reply)).toMatchObject({ ok: false, reason: expect.stringMatching(/clinical advice/) });
  });

  it("does not reject ordinary administrative replies", () => {
    for (const reply of [
      "Our opening hours are: Mon: 09:00-17:30, Sat: 09:00-16:00, Sun: closed.",
      "We're at 12 High Street, Leeds, LS1 4AB.",
      "A Routine Check-up is £55 and takes about 20 minutes. Would you like to request an appointment?",
      "I've asked the team to get back to you here. In the meantime I can help with prices or an appointment request.",
      "You may need to bring photo ID.",
      "The team will contact you to confirm the date and time.",
    ]) expect(bad(reply)).toEqual({ ok: true });
  });

  it("allows the practice's own wording verbatim, even clinical-sounding text it published, but nothing the model adds", () => {
    const withAftercare = {
      ...k,
      settings: { ...k.settings, appointmentPreparation: "Please avoid eating for two hours before your appointment." },
    };
    expect(validateReply("Please avoid eating for two hours before your appointment.", withAftercare)).toEqual({ ok: true });
    expect(validateReply("Please avoid eating for two hours before your appointment. Take some ibuprofen afterwards.", withAftercare)).toMatchObject({ ok: false });
  });

  it("allows the practice's own policy and FAQ wording verbatim, even with amounts and the word 'confirmed'", () => {
    expect(bad("A £20 deposit is taken when your appointment is confirmed.")).toEqual({ ok: true });
    expect(bad("Please give 24 hours' notice. Late cancellations may be charged 50%.")).toEqual({ ok: true });
    expect(bad("We work by appointment, so please book ahead.")).toEqual({ ok: true });
  });

  it("still checks what the model adds around quoted practice text, and paraphrases of it", () => {
    expect(bad("A £20 deposit is taken when your appointment is confirmed. Yes, we have a slot on Friday.")).toMatchObject({ ok: false, reason: "claims availability" });
    expect(bad("A £20 deposit is taken when your appointment is confirmed. Your appointment is confirmed too.")).toMatchObject({ ok: false });
    expect(bad("A £25 deposit is taken when your appointment is confirmed.")).toMatchObject({ ok: false });   // altered amount is not quoted text
    expect(bad("The Routine Check-up is £20.")).toMatchObject({ ok: false });   // £20 appears in the deposit policy, but not as this service's price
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
    expect(formatOpeningHours(elmStreetDental().practice.openingHours)).toContain("Sun: closed");
  });

  it("includes only the given practice's data, prices and policies", () => {
    const a = renderKnowledge(elmStreetDental());
    const b = renderKnowledge(otherPractice());
    expect(a).toContain("Routine Check-up [Examinations]: £55");
    expect(a).toContain("Composite Filling [Restorative]: from £95");
    expect(a).toContain("price not listed");
    expect(a).toContain("24 hours' notice");
    expect(a).not.toContain("Riverside Dental Care");
    expect(a).not.toContain("Dental Implant Consultation");
    expect(b).toContain("Dental Implant Consultation [Implants]: £60");
    expect(b).not.toContain("Routine Check-up");
    expect(b).not.toContain("Elm Street Dental");
  });
});
