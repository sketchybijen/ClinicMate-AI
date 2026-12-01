import { describe, expect, it } from "vitest";
import { buildReminderText, formatAppointmentTime } from "@/lib/appointments/reminder";

const plan = (over: Partial<Parameters<typeof buildReminderText>[0]> = {}) => ({
  first_name: "Pat", starts_at: "2026-12-08T14:30:00Z", location_name: "Elm Street Dental", location_phone: "01234 567890", practice_name: "Elm Street Dental", ...over,
});

describe("reminder text", () => {
  it("shows UK time: GMT in winter, BST in summer", () => {
    expect(formatAppointmentTime("2026-12-08T14:30:00Z").time).toBe("14:30");
    expect(formatAppointmentTime("2026-07-14T14:30:00Z").time).toBe("15:30");
    expect(formatAppointmentTime("2026-12-08T14:30:00Z").date).toBe("Tuesday 8 December");
    // 23:30 UTC in summer is already the next day in the UK
    expect(formatAppointmentTime("2026-07-14T23:30:00Z")).toEqual({ date: "Wednesday 15 July", time: "00:30" });
  });

  it("is a fixed administrative message: date, time, place, how to change it, and how to stop", () => {
    const t = buildReminderText(plan());
    expect(t).toBe("Hello Pat, this is a reminder of your appointment at Elm Street Dental on Tuesday 8 December at 14:30. If you need to change or cancel it, please call us on 01234 567890 or reply to this message. Reply STOP to stop receiving messages.");
  });

  it("copes with no first name, no phone and a differently named location", () => {
    const t = buildReminderText(plan({ first_name: null, location_phone: null, location_name: "High Street" }));
    expect(t.startsWith("Hello, this is")).toBe(true);
    expect(t).toContain("Elm Street Dental (High Street)");
    expect(t).toContain("please reply to this message");
    expect(t).not.toContain("call us");
  });

  it("never contains treatment, price or clinical words", () => {
    expect(buildReminderText(plan())).not.toMatch(/£|treatment|pain|filling|crown|extraction|price|cost/i);
  });
});
