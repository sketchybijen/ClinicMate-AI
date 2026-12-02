import { describe, expect, it } from "vitest";
import { ZodError, z } from "zod";
import { fail } from "@/lib/api/response";
import {
  APPOINTMENT_TYPES, APPOINTMENT_TYPE_LABELS, WEEKDAYS, WEEKDAY_LABELS,
  appointmentCreateSchema, workingHoursEntrySchema, workingHoursSchema,
} from "@/lib/validation/appointments";
import { NO_ERRORS, fieldIssues, hasErrors, toFormErrors, type FieldMetaMap } from "@/components/patients/form-errors";

const META: FieldMetaMap = {
  patientId: { label: "Patient", id: "appt-patient" },
  appointmentType: { label: "Appointment type", id: "appt-type" },
  preferences: { label: "Preferences", id: "prefs" },
};

const asResult = (details: unknown, code = "validation_error", message = "Invalid input") => ({ code, message, details });

describe("fieldIssues", () => {
  it("reads the { path, message } pairs the API sends", () => {
    expect(fieldIssues([{ path: "patientId", message: "Required" }])).toEqual([{ path: "patientId", message: "Required" }]);
  });

  it("ignores details that are not validation issues", () => {
    expect(fieldIssues(undefined)).toEqual([]);
    expect(fieldIssues("boom")).toEqual([]);
    // A duplicate-match 409 puts candidate records in details, not issues.
    expect(fieldIssues([{ patientId: "abc", reasons: ["Same mobile"] }])).toEqual([]);
  });
});

describe("toFormErrors", () => {
  it("puts each message against its own field instead of joining them", () => {
    const errors = toFormErrors(
      asResult([
        { path: "patientId", message: "Choose a patient." },
        { path: "appointmentType", message: "Invalid option." },
      ]),
      META,
    );
    expect(errors.fields).toEqual({ patientId: "Choose a patient.", appointmentType: "Invalid option." });
    expect(errors.summary).toBeNull();
    expect(hasErrors(errors)).toBe(true);
  });

  it("keeps the first message when one field fails twice", () => {
    const errors = toFormErrors(
      asResult([
        { path: "patientId", message: "Required" },
        { path: "patientId", message: "Must be a uuid" },
      ]),
      META,
    );
    expect(errors.fields.patientId).toBe("Required");
  });

  it("attributes a nested path to its nearest mapped ancestor", () => {
    const errors = toFormErrors(asResult([{ path: "preferences.preferredChannel", message: "Pick a channel." }]), META);
    expect(errors.fields).toEqual({ preferences: "Pick a channel." });
  });

  it("never drops an issue it cannot place on a field", () => {
    const errors = toFormErrors(asResult([{ path: "somethingNew", message: "That is not allowed." }]), META);
    expect(errors.fields).toEqual({});
    expect(errors.summary).toBe("That is not allowed.");
    expect(hasErrors(errors)).toBe(true);
  });

  it("falls back to the message for a failure that is not about a field", () => {
    const errors = toFormErrors({ code: "double_booked", message: "That slot is taken.", details: undefined }, META);
    expect(errors).toEqual({ summary: "That slot is taken.", fields: {} });
  });

  it("reports nothing when there is nothing wrong", () => {
    expect(hasErrors(NO_ERRORS)).toBe(false);
  });
});

describe("end to end with the real API error envelope", () => {
  /** Runs a schema the way a route does and reads the body the browser would receive. */
  async function rejection(input: unknown) {
    const parsed = appointmentCreateSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    const err = new ZodError((parsed as { error: z.ZodError }).error.issues);
    const res = fail(422, "validation_error", "Invalid input", err.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
    const body = (await res.json()) as { error: { code: string; message: string; details: unknown } };
    return body.error;
  }

  it("names the fields a real rejected booking failed on", async () => {
    const errors = toFormErrors(
      await rejection({
        patientId: "not-a-uuid",
        locationId: "11111111-1111-4111-8111-111111111111",
        appointmentType: "Check-up",
        startsAt: "2026-12-02T09:00:00+00:00",
        endsAt: "2026-12-02T09:30:00+00:00",
      }),
      { patientId: { label: "Patient", id: "appt-patient" }, appointmentType: { label: "Appointment type", id: "appt-type" } },
    );
    expect(Object.keys(errors.fields).sort()).toEqual(["appointmentType", "patientId"]);
    expect(errors.summary).toBeNull();
  });
});

describe("appointment type labels", () => {
  it("labels every stored value, so the dropdown can never offer one the database rejects", () => {
    for (const type of APPOINTMENT_TYPES) {
      expect(APPOINTMENT_TYPE_LABELS[type]).toBeTruthy();
      expect(appointmentCreateSchema.shape.appointmentType.safeParse(type).success).toBe(true);
    }
    expect(Object.keys(APPOINTMENT_TYPE_LABELS).sort()).toEqual([...APPOINTMENT_TYPES].sort());
  });

  it("rejects the free text the form used to accept", () => {
    // The old input let someone type this; the schema and the check constraint both refuse it.
    expect(appointmentCreateSchema.shape.appointmentType.safeParse("Check-up").success).toBe(false);
  });
});

describe("working hours validation", () => {
  it("accepts a weekly shift", () => {
    const r = workingHoursEntrySchema.safeParse({ locationId: "11111111-1111-4111-8111-111111111111", weekday: "mon", startsAt: "09:00", endsAt: "17:00" });
    expect(r.success).toBe(true);
  });

  it("rejects an end that is not after the start, and names the field", () => {
    const r = workingHoursEntrySchema.safeParse({ locationId: "11111111-1111-4111-8111-111111111111", weekday: "mon", startsAt: "17:00", endsAt: "09:00" });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].path.join(".")).toBe("endsAt");
  });

  it("rejects a time that is not 24-hour HH:MM", () => {
    for (const bad of ["9:00", "25:00", "09:60", "09:00:00", "nine"]) {
      const r = workingHoursEntrySchema.safeParse({ locationId: "11111111-1111-4111-8111-111111111111", weekday: "mon", startsAt: bad, endsAt: "17:00" });
      expect(r.success, bad).toBe(false);
    }
  });

  it("rejects a day that is not a weekday", () => {
    const r = workingHoursEntrySchema.safeParse({ locationId: "11111111-1111-4111-8111-111111111111", weekday: "funday", startsAt: "09:00", endsAt: "17:00" });
    expect(r.success).toBe(false);
  });

  it("labels every weekday the schema allows", () => {
    for (const d of WEEKDAYS) expect(WEEKDAY_LABELS[d]).toBeTruthy();
    expect(Object.keys(WEEKDAY_LABELS).sort()).toEqual([...WEEKDAYS].sort());
  });

  it("accepts an empty pattern, which clears the hours", () => {
    expect(workingHoursSchema.safeParse([]).success).toBe(true);
  });
});
