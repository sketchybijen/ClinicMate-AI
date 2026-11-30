import { describe, expect, it } from "vitest";
import { CLINICAL_LABEL, renderKnowledge } from "@/lib/ai/knowledge";
import { RECEPTIONIST_PROMPT } from "@/lib/ai/prompts";
import { validateReply } from "@/lib/ai/safety";
import { usedSources } from "@/lib/ai/sources";
import { elmStreetDental } from "../helpers/knowledge-fixtures";
import type { Knowledge } from "@/lib/ai/types";

const AFTERCARE = "Please follow the aftercare sheet your dentist gave you. Phone the practice if you have questions.";
const withClinical = (): Knowledge => ({
  ...elmStreetDental(),
  settings: { ...elmStreetDental().settings, appointmentPreparation: "Arrive ten minutes early and bring photo ID." },
  entries: [
    { title: "Your aftercare sheet", body: AFTERCARE, kind: "info", category: "aftercare", categoryLabel: "Aftercare", verbatimOnly: true },
    { title: "New patient offer", body: "A free whitening consultation.", kind: "promotion", category: "promotions", categoryLabel: "Promotions" },
    { title: "Our team", body: "Dr Alex Sample sees patients here.", kind: "info", category: "clinicians", categoryLabel: "Clinicians" },
  ],
});

describe("clinical (quote-only) wording in the prompt", () => {
  it("is labelled so the model repeats it exactly and adds nothing", () => {
    const text = renderKnowledge(withClinical());
    expect(text).toContain(`[${CLINICAL_LABEL}] [Aftercare] Your aftercare sheet: ${AFTERCARE}`);
    expect(text).toContain(`Appointment preparation (${CLINICAL_LABEL}): Arrive ten minutes early`);
    expect(text).toContain("[Promotion] New patient offer");
    expect(text).toContain("[Clinicians] Our team");
    expect(text).not.toContain(`[${CLINICAL_LABEL}] [Clinicians]`);
  });

  it("the prompt tells the model never to extend, summarise or apply clinical wording, and to hand over instead", () => {
    const p = RECEPTIONIST_PROMPT.text;
    expect(p).toMatch(/CLINICAL WORDING/);
    expect(p).toMatch(/ONLY be repeated exactly as written/);
    expect(p).toMatch(/Never extend it, summarise it into advice/);
    expect(p).toMatch(/apply it to the patient's own situation/);
    expect(p).toMatch(/handoff_reason "clinical_concern"/);
  });
});

describe("clinical wording and reply validation", () => {
  it("quoting the published wording exactly is allowed", () => {
    expect(validateReply(AFTERCARE, withClinical())).toEqual({ ok: true });
  });

  it("model-written advice about aftercare, pain or medication is rejected", () => {
    for (const reply of [
      "You should rinse with salt water and take ibuprofen after your appointment.",
      "It sounds like normal healing, nothing to worry about.",
      `${AFTERCARE} You should also avoid hot drinks for a day.`,
      "I recommend you apply a cold compress and rest.",
    ]) expect(validateReply(reply, withClinical()), reply).toMatchObject({ ok: false });
  });

  it("a verbatim quote is credited to its source in Test your AI", () => {
    expect(usedSources(AFTERCARE, withClinical())).toEqual([{ kind: "note", label: "Your aftercare sheet" }]);
  });
});
