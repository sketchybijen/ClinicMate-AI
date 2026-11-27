import { describe, it, expect } from "vitest";
import { onboardingSalonSchema, openingHoursSchema, salonUpdateSchema, settingsUpdateSchema } from "@/lib/validation/salon";

describe("onboarding validation", () => {
  const valid = { name: "Glow Nails", category: "nails", ownerName: "Sam", addressLine1: "1 High St", city: "London", postcode: "sw1a1aa", openingHours: { mon: { open: "09:00", close: "17:00" }, sun: { closed: true } } };

  it("accepts a valid payload and normalises blanks to null", () => {
    const r = onboardingSalonSchema.parse({ ...valid, addressLine2: "  ", phone: "" });
    expect(r.addressLine2).toBeNull();
    expect(r.phone).toBeNull();
    expect(r.postcode).toBe("SW1A 1AA");
  });

  it("rejects unknown categories, empty names and bad hours", () => {
    expect(onboardingSalonSchema.safeParse({ ...valid, category: "plumbing" }).success).toBe(false);
    expect(onboardingSalonSchema.safeParse({ ...valid, name: "  " }).success).toBe(false);
    expect(openingHoursSchema.safeParse({ mon: { open: "18:00", close: "09:00" } }).success).toBe(false);
    expect(openingHoursSchema.safeParse({ mon: { open: "9am", close: "5pm" } }).success).toBe(false);
    expect(openingHoursSchema.safeParse({ funday: { closed: true } }).success).toBe(false);
  });

  it("requires a UK address and normalises a UK phone to E.164", () => {
    expect(onboardingSalonSchema.safeParse({ ...valid, postcode: "10001" }).success).toBe(false);
    expect(onboardingSalonSchema.safeParse({ ...valid, addressLine1: "" }).success).toBe(false);
    expect(onboardingSalonSchema.parse({ ...valid, phone: "07912 345678" }).phone).toBe("+447912345678");
    expect(onboardingSalonSchema.safeParse({ ...valid, phone: "+1 202 555 0123" }).success).toBe(false);
  });

  it("does not let a caller smuggle in a salon_id", () => {
    const r = onboardingSalonSchema.parse({ ...valid, salon_id: "00000000-0000-0000-0000-000000000000" });
    expect(r).not.toHaveProperty("salon_id");
  });
});

describe("update validation", () => {
  it("requires at least one field", () => {
    expect(salonUpdateSchema.safeParse({}).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({}).success).toBe(false);
  });
  it("validates emails and retention range", () => {
    expect(settingsUpdateSchema.safeParse({ notificationEmails: ["nope"] }).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({ dataRetentionDays: 5 }).success).toBe(false);
    expect(settingsUpdateSchema.safeParse({ dataRetentionDays: 90, aiEnabled: false }).success).toBe(true);
  });
});
