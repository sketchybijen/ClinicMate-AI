import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPOINTMENT_NOTES_TEMPLATE,
  MAX_NOTES_TEMPLATE_LENGTH,
  isUntouchedTemplate,
  notesTemplateFor,
} from "@/lib/appointments/notes-template";
import { settingsUpdateSchema } from "@/lib/validation/practice";
import { TASK_KINDS, TASK_KIND_LABELS, taskCreateSchema } from "@/lib/validation/patients";

describe("notesTemplateFor", () => {
  it("falls back to the built-in default when the practice has never set one", () => {
    expect(notesTemplateFor(null)).toBe(DEFAULT_APPOINTMENT_NOTES_TEMPLATE);
    expect(notesTemplateFor(undefined)).toBe(DEFAULT_APPOINTMENT_NOTES_TEMPLATE);
  });

  it("uses the practice's own template when it has one", () => {
    expect(notesTemplateFor("Reason:\nReferred by:")).toBe("Reason:\nReferred by:");
  });

  it("treats an empty template as a deliberate choice, not as unset", () => {
    // Otherwise a practice could never turn the prefill off.
    expect(notesTemplateFor("")).toBe("");
  });
});

describe("isUntouchedTemplate", () => {
  const template = DEFAULT_APPOINTMENT_NOTES_TEMPLATE;

  it("recognises a template nobody has typed into", () => {
    expect(isUntouchedTemplate(template, template)).toBe(true);
  });

  it("ignores surrounding whitespace the textarea may add", () => {
    expect(isUntouchedTemplate(`\n${template}  `, template)).toBe(true);
  });

  it("treats any real edit as the person's own text", () => {
    expect(isUntouchedTemplate(`${template}\nBroken bracket, in pain`, template)).toBe(false);
    expect(isUntouchedTemplate(template.replace("Reason for visit:", "Reason: check-up"), template)).toBe(false);
  });

  it("is false for an empty box when a template was offered", () => {
    // The person cleared it on purpose; we must not treat that as "still the template".
    expect(isUntouchedTemplate("", template)).toBe(false);
  });

  it("is true when there is no template and the box is empty", () => {
    expect(isUntouchedTemplate("", "")).toBe(true);
  });
});

describe("the default template", () => {
  it("fits the column", () => {
    expect(DEFAULT_APPOINTMENT_NOTES_TEMPLATE.length).toBeLessThanOrEqual(MAX_NOTES_TEMPLATE_LENGTH);
  });

  it("prompts for administrative detail, not clinical", () => {
    // The booking form states that notes are administrative; the default must not invite a
    // diagnosis or a treatment plan into a field that is not for them.
    const lowered = DEFAULT_APPOINTMENT_NOTES_TEMPLATE.toLowerCase();
    for (const word of ["diagnosis", "treatment plan", "medication", "prescription", "x-ray"]) {
      expect(lowered).not.toContain(word);
    }
  });
});

describe("settings validation", () => {
  it("accepts a practice's own template", () => {
    const parsed = settingsUpdateSchema.safeParse({ appointmentNotesTemplate: "Reason:\nBooked by:" });
    expect(parsed.success).toBe(true);
  });

  it("accepts null, which resets to the default", () => {
    expect(settingsUpdateSchema.safeParse({ appointmentNotesTemplate: null }).success).toBe(true);
  });

  it("accepts an empty string, which means no template", () => {
    expect(settingsUpdateSchema.safeParse({ appointmentNotesTemplate: "" }).success).toBe(true);
  });

  it("rejects a template longer than the column allows", () => {
    const tooLong = "x".repeat(MAX_NOTES_TEMPLATE_LENGTH + 1);
    const parsed = settingsUpdateSchema.safeParse({ appointmentNotesTemplate: tooLong });
    expect(parsed.success).toBe(false);
  });

  it("keeps the field optional, so other settings can be patched alone", () => {
    expect(settingsUpdateSchema.safeParse({ aiEnabled: false }).success).toBe(true);
  });
});

describe("task kinds", () => {
  it("offers every kind the database allows", () => {
    // UI/UX backlog 7.1: staff may pick any kind, including ones the automation engine uses.
    expect([...TASK_KINDS].sort()).toEqual([
      "appointment_request", "awaiting_patient", "cancellation_follow_up", "handover", "manual",
      "new_lead", "other", "recall", "treatment_follow_up", "unanswered_enquiry",
    ]);
  });

  it("labels every kind, so the dropdown never shows a raw enum value", () => {
    for (const k of TASK_KINDS) {
      expect(TASK_KIND_LABELS[k]).toBeTruthy();
      expect(TASK_KIND_LABELS[k]).not.toContain("_");
    }
    expect(Object.keys(TASK_KIND_LABELS).sort()).toEqual([...TASK_KINDS].sort());
  });

  it("accepts a practitioner assignee alongside a staff assignee", () => {
    const parsed = taskCreateSchema.safeParse({
      title: "Check the lab work came back",
      assignedTo: "11111111-1111-4111-8111-111111111111",
      assignedPractitionerId: "22222222-2222-4222-8222-222222222222",
    });
    expect(parsed.success).toBe(true);
  });

  it("does not accept an origin from the browser", () => {
    // origin is derived by the database; a staff task must never be able to pose as automatic.
    const parsed = taskCreateSchema.safeParse({ title: "x", origin: "automation" });
    expect(parsed.success && "origin" in parsed.data).toBe(false);
  });
});
