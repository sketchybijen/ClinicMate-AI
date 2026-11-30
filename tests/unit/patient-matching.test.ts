import { describe, it, expect } from "vitest";
import { PHONE_CASES } from "../helpers/phone-cases";
import { displayName, editDistance, nameKey, normaliseEmail, normaliseName, normalisePhone } from "@/lib/patients/normalise";
import { classifyMatch, decideIntake, type ExistingPatient, type IncomingPatient } from "@/lib/patients/matching";
import { isStopRequest } from "@/lib/conversation/opt-out";

const patient = (over: Partial<ExistingPatient> = {}): ExistingPatient => ({
  id: over.id ?? "p1", firstName: "Alice", lastName: "Synthetic", name: null, dateOfBirth: "1985-03-02", waId: null, status: "active",
  phones: [], emails: [], externalIds: [], ...over,
});
const incoming = (over: Partial<IncomingPatient> = {}): IncomingPatient => ({ firstName: "Alice", lastName: "Synthetic", ...over });

describe("normalisation", () => {
  for (const [input, expected] of PHONE_CASES) {
    it(`normalisePhone(${JSON.stringify(input)}) matches the SQL function: ${expected}`, () => {
      expect(normalisePhone(input)).toBe(expected);
    });
  }
  it("normalises emails and rejects invalid ones", () => {
    expect(normaliseEmail("  Alice@Example.COM ")).toBe("alice@example.com");
    expect(normaliseEmail("nope")).toBeNull();
    expect(normaliseEmail(null)).toBeNull();
  });
  it("normalises names: case, accents, punctuation", () => {
    expect(normaliseName("  José  O'Neil ")).toBe("jose o'neil");
    expect(nameKey("O'Neil")).toBe(nameKey("O Neil"));
    expect(nameKey("Smith-Jones")).toBe(nameKey("smith jones"));
  });
  it("computes edit distance and display names", () => {
    expect(editDistance("smith", "smyth")).toBe(1);
    expect(editDistance("", "abc")).toBe(3);
    expect(displayName({ firstName: "A", lastName: "B" })).toBe("A B");
    expect(displayName({ name: "WhatsApp Name" })).toBe("WhatsApp Name");
    expect(displayName({ waId: "447700900001" })).toBe("+447700900001");
    expect(displayName({})).toBe("Unnamed");
  });
});

describe("classifyMatch", () => {
  it("the practice system's record number is authoritative both ways", () => {
    const ex = patient({ externalIds: [{ system: "dentally", externalId: "D-1" }], firstName: "Other", lastName: "Name" });
    expect(classifyMatch(incoming({ externalSystem: "Dentally", externalId: "D-1" }), ex).tier).toBe("certain");
    const different = classifyMatch(incoming({ externalSystem: "dentally", externalId: "D-2" }), patient({ externalIds: [{ system: "dentally", externalId: "D-1" }] }));
    expect(different.tier).toBe("none");
  });

  it("certain: phone + full name, DOB + full name, email + DOB + surname, email + full name", () => {
    expect(classifyMatch(incoming({ mobile: "07700 900111" }), patient({ phones: ["447700900111"] })).tier).toBe("certain");
    expect(classifyMatch(incoming({ dateOfBirth: "1985-03-02" }), patient()).tier).toBe("certain");
    expect(classifyMatch(incoming({ firstName: null, email: "A@x.com", dateOfBirth: "1985-03-02" }), patient({ emails: ["a@x.com"] })).tier).toBe("certain");
    expect(classifyMatch(incoming({ email: "a@x.com", dateOfBirth: null }), patient({ emails: ["a@x.com"], dateOfBirth: null })).tier).toBe("certain");
  });

  it("a shared phone number alone is NOT enough: families share numbers", () => {
    const r = classifyMatch({ firstName: "Tom", lastName: "Synthetic", mobile: "07700 900111" }, patient({ phones: ["447700900111"] }));
    expect(r.tier).toBe("uncertain");
    expect(classifyMatch({ firstName: "Zed", lastName: "Other", mobile: "07700 900111" }, patient({ phones: ["447700900111"] })).tier).toBe("uncertain");
  });

  it("the WhatsApp number counts as a phone", () => {
    expect(classifyMatch(incoming({ mobile: "+44 7700 900222" }), patient({ waId: "447700900222" })).tier).toBe("certain");
  });

  it("a conflicting date of birth blocks 'certain' and kills weak name-only matches", () => {
    expect(classifyMatch(incoming({ mobile: "07700 900111", dateOfBirth: "1990-01-01" }), patient({ phones: ["447700900111"] })).tier).toBe("uncertain");
    expect(classifyMatch(incoming({ dateOfBirth: "1990-01-01" }), patient()).tier).toBe("none");
  });

  it("same name with no other information is uncertain, never certain", () => {
    expect(classifyMatch(incoming({ dateOfBirth: null }), patient({ dateOfBirth: null })).tier).toBe("uncertain");
  });

  it("tolerates initials, typos and punctuation", () => {
    expect(classifyMatch(incoming({ firstName: "A", dateOfBirth: "1985-03-02" }), patient()).tier).not.toBe("none");
    expect(classifyMatch(incoming({ lastName: "Synthettic", dateOfBirth: "1985-03-02" }), patient()).tier).toBe("uncertain");
    expect(classifyMatch({ firstName: "Pat", lastName: "O'Neil", dateOfBirth: "1970-01-01" }, patient({ firstName: "Pat", lastName: "Oneil", dateOfBirth: "1970-01-01" })).tier).toBe("certain");
  });

  it("different people are none", () => {
    expect(classifyMatch({ firstName: "Bob", lastName: "Different", dateOfBirth: "1960-06-06" }, patient()).tier).toBe("none");
  });

  it("explains itself", () => {
    const r = classifyMatch(incoming({ dateOfBirth: "1985-03-02" }), patient());
    expect(r.reasons).toEqual(expect.arrayContaining(["Same date of birth", "Same surname", "Same first name"]));
    expect(r.score).toBeGreaterThanOrEqual(85);
  });

  it("uses the WhatsApp profile name only when there is no structured name", () => {
    const r = classifyMatch({ firstName: "Sam", lastName: "Known", mobile: "07700 900333" }, patient({ firstName: null, lastName: null, name: "Sam Known", phones: ["447700900333"] }));
    expect(["certain", "uncertain"]).toContain(r.tier);
  });
});

describe("decideIntake", () => {
  it("creates when nothing matches", () => {
    expect(decideIntake(incoming({ firstName: "New", lastName: "Person" }), [patient()]).action).toBe("create");
    expect(decideIntake(incoming(), []).action).toBe("create");
  });
  it("links when exactly one certain match and nothing else is plausible", () => {
    const d = decideIntake(incoming({ dateOfBirth: "1985-03-02" }), [patient(), patient({ id: "p2", firstName: "Zed", lastName: "Else", dateOfBirth: null })]);
    expect(d).toMatchObject({ action: "link", patientId: "p1" });
  });
  it("sends several candidates, or a certain match plus another plausible one, to a person", () => {
    const twins = [patient({ id: "a" }), patient({ id: "b" })];
    expect(decideIntake(incoming({ dateOfBirth: "1985-03-02" }), twins).action).toBe("review");
    const d = decideIntake(incoming({ dateOfBirth: "1985-03-02", mobile: "07700 900111" }), [patient({ id: "a" }), patient({ id: "b", firstName: "Zed", lastName: "Other", dateOfBirth: null, phones: ["447700900111"] })]);
    expect(d.action).toBe("review");
  });
  it("a record number match links even if weaker candidates exist", () => {
    const d = decideIntake(incoming({ externalSystem: "exact", externalId: "E-9" }), [patient({ id: "a", externalIds: [{ system: "exact", externalId: "E-9" }] }), patient({ id: "b" })]);
    expect(d).toMatchObject({ action: "link", patientId: "a" });
  });
  it("uncertain matches are reviewed, ranked by score", () => {
    const d = decideIntake({ firstName: "Tom", lastName: "Synthetic", mobile: "07700 900111" }, [patient({ id: "a", phones: ["447700900111"] }), patient({ id: "b", firstName: "Tomm", phones: [] })]);
    expect(d.action).toBe("review");
    if (d.action === "review") expect(d.candidates[0].patient.id).toBe("a");
  });
});

describe("a synthetic import never creates a duplicate", () => {
  // Simulates batch intake: create adds a patient, link adds nothing, review queues. Rows are
  // realistic mess: reordered columns, typos, formats, a repeated row, a shared family phone.
  const rows: IncomingPatient[] = [
    { firstName: "Alice", lastName: "Synthetic", dateOfBirth: "1985-03-02", mobile: "07700 900111", email: "alice@example.com" },
    { firstName: "Alice", lastName: "Synthetic", dateOfBirth: "1985-03-02", mobile: "+44 7700 900111" },       // exact repeat, other format
    { firstName: "A", lastName: "Synthetic", dateOfBirth: "1985-03-02" },                                       // initial only
    { firstName: "Bob", lastName: "Different", dateOfBirth: "1960-06-06", mobile: "07700 900222" },
    { firstName: "Tom", lastName: "Different", dateOfBirth: "2015-01-01", mobile: "07700 900222" },             // family: shared phone
    { firstName: "Carol", lastName: "Third", dateOfBirth: "1975-05-05", externalSystem: "dentally", externalId: "D-3" },
    { firstName: "Carol", lastName: "Third", dateOfBirth: "1975-05-05", externalSystem: "dentally", externalId: "D-3", email: "carol@example.com" },
    { firstName: "Caroline", lastName: "Third", externalSystem: "dentally", externalId: "D-4" },                 // another PMS record: different person
  ];

  it("links certain repeats, queues uncertain ones, creates the rest", () => {
    const existing: ExistingPatient[] = [];
    const reviews: number[] = [];
    let n = 0;
    rows.forEach((row, i) => {
      const d = decideIntake(row, existing);
      if (d.action === "create") {
        existing.push({
          id: `p${++n}`, firstName: row.firstName ?? null, lastName: row.lastName ?? null, dateOfBirth: row.dateOfBirth ?? null, waId: null, status: "active",
          phones: [row.mobile, row.phone].map(normalisePhone).filter((v): v is string => !!v), emails: row.email ? [row.email.toLowerCase()] : [],
          externalIds: row.externalSystem && row.externalId ? [{ system: row.externalSystem, externalId: row.externalId }] : [],
        });
      } else if (d.action === "review") reviews.push(i);
    });
    // Alice (rows 0-2: repeat linked, initial-only row is not "certain" without more evidence but must not create a 2nd Alice)
    const alices = existing.filter((p) => p.lastName === "Synthetic");
    expect(alices).toHaveLength(1);
    expect(reviews).toContain(4);                                  // Tom shares Bob's phone: a person decides
    expect(existing.filter((p) => p.lastName === "Third").map((p) => p.externalIds[0].externalId)).toEqual(["D-3", "D-4"]);   // D-3 once, D-4 separate
    expect(existing).toHaveLength(4);                               // Alice, Bob, Carol, Caroline: no duplicates
  });
});

describe("STOP keyword", () => {
  it("matches whole-message opt-out requests only", () => {
    for (const t of ["STOP", "stop", " Stop. ", "UNSUBSCRIBE", "stop all", "Opt out", "opt-out"]) expect(isStopRequest(t), t).toBe(true);
    for (const t of ["please don't stop the appointment", "can you stop by tomorrow", "cancel", "Stop messaging me about the offer", "", "what time do you close"]) expect(isStopRequest(t), t).toBe(false);
  });
});
