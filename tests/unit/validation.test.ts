import { describe, it, expect } from "vitest";
import { locationSchema, onboardingPracticeSchema, openingHoursSchema, practiceUpdateSchema, settingsUpdateSchema } from "@/lib/validation/practice";

describe("onboarding validation", () => {
  const valid = { practiceName: "Elm Street Dental", ownerName: "Sam", addressLine1: "1 High St", city: "London", postcode: "sw1a1aa", openingHours: { mon: { open: "09:00", close: "17:00" }, sun: { closed: true } } };

  it("accepts a valid payload and normalises blanks to null", () => {
    const r = onboardingPracticeSchema.parse({ ...valid, addressLine2: "  ", phone: "", organisationName: "" });
    expect(r.addressLine2).toBeNull();
    expect(r.phone).toBeNull();
    expect(r.organisationName).toBeNull();
    expect(r.postcode).toBe("SW1A 1AA");
  });

  it("rejects empty names and bad hours", () => {
    expect(onboardingPracticeSchema.safeParse({ ...valid, practiceName: "  " }).success).toBe(false);
    expect(onboardingPracticeSchema.safeParse({ ...valid, ownerName: "" }).success).toBe(false);
    expect(openingHoursSchema.safeParse({ mon: { open: "18:00", close: "09:00" } }).success).toBe(false);
    expect(openingHoursSchema.safeParse({ mon: { open: "9am", close: "5pm" } }).success).toBe(false);
    expect(openingHoursSchema.safeParse({ funday: { closed: true } }).success).toBe(false);
  });

  it("requires a UK address and normalises a UK phone to E.164", () => {
    expect(onboardingPracticeSchema.safeParse({ ...valid, postcode: "10001" }).success).toBe(false);
    expect(onboardingPracticeSchema.safeParse({ ...valid, addressLine1: "" }).success).toBe(false);
    expect(onboardingPracticeSchema.parse({ ...valid, phone: "07912 345678" }).phone).toBe("+447912345678");
    expect(onboardingPracticeSchema.safeParse({ ...valid, phone: "+1 202 555 0123" }).success).toBe(false);
  });

  it("does not let a caller smuggle in a practice_id, organisation_id or role", () => {
    const r = onboardingPracticeSchema.parse({ ...valid, practice_id: "00000000-0000-0000-0000-000000000000", organisation_id: "x", role: "organisation_owner" });
    expect(r).not.toHaveProperty("practice_id");
    expect(r).not.toHaveProperty("organisation_id");
    expect(r).not.toHaveProperty("role");
  });
});

describe("patient create validation", () => {
  it("accepts omitted optional fields (only one of first or last name is required)", async () => {
    const { patientCreateSchema } = await import("@/lib/validation/patients");
    const r = patientCreateSchema.parse({ lastName: "Synthetic" });
    expect(r).toMatchObject({ lastName: "Synthetic", status: "active", confirmNotDuplicate: false });
    expect(patientCreateSchema.safeParse({}).success).toBe(false);
    expect(patientCreateSchema.safeParse({ firstName: "  ", lastName: "" }).success).toBe(false);
  });
  it("does not accept a practice, source or opt-out flag from the client", async () => {
    const { patientCreateSchema } = await import("@/lib/validation/patients");
    const r = patientCreateSchema.parse({ firstName: "A", practice_id: "x", practiceId: "x", source: "pms_sync", optedOut: false });
    for (const k of ["practice_id", "practiceId", "source", "optedOut"]) expect(r).not.toHaveProperty(k);
  });
});

describe("location validation", () => {
  const valid = { name: "Elm Street North", addressLine1: "9 North Rd", city: "Leeds", postcode: "ls29ab" };
  it("accepts a valid location and normalises the postcode", () => {
    expect(locationSchema.parse(valid).postcode).toBe("LS2 9AB");
  });
  it("requires a name and a UK address", () => {
    expect(locationSchema.safeParse({ ...valid, name: "" }).success).toBe(false);
    expect(locationSchema.safeParse({ ...valid, postcode: "nope" }).success).toBe(false);
  });
});

describe("update validation", () => {
  it("requires at least one field", () => {
    expect(practiceUpdateSchema.safeParse({}).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({}).success).toBe(false);
  });
  it("only accepts non-knowledge practice fields", () => {
    expect(practiceUpdateSchema.safeParse({ timezone: "Europe/London", currency: "gbp" }).success).toBe(true);
    // name, address and hours are knowledge: they go through the Knowledge Centre draft/publish flow
    expect(practiceUpdateSchema.parse({ timezone: "Europe/London", name: "Hacked" })).toEqual({ timezone: "Europe/London" });
  });
  it("validates emails and retention range", () => {
    expect(settingsUpdateSchema.safeParse({ notificationEmails: ["nope"] }).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({ dataRetentionDays: 5 }).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({ dataRetentionDays: 90, aiEnabled: false }).success).toBe(true);
  });
});
