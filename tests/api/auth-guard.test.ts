import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase, type FakeScenario } from "../helpers/fake-supabase";

// Replace the cookie-bound Supabase client so route handlers can run outside Next.
const scenario: FakeScenario = { user: null };
const rpc = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fakeSupabase(() => scenario, (...a) => rpc(...a)) }));

import { GET as getSummary } from "@/app/api/dashboard/summary/route";
import { GET as getSettings, PATCH as patchSettings } from "@/app/api/settings/route";
import { POST as onboard } from "@/app/api/onboarding/practice/route";

const json = (body: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const PRACTICE = { id: "11111111-1111-4111-8111-111111111111", organisation_id: "22222222-2222-4222-8222-222222222222", name: "Elm Street Dental" };

beforeEach(() => {
  scenario.user = null; scenario.practices = []; scenario.organisationRole = null; scenario.member = null; scenario.memberLocations = [];
  rpc.mockReset();
});

describe("API authentication", () => {
  it("rejects unauthenticated requests with 401 and the standard error envelope", async () => {
    for (const res of [await getSummary(), await getSettings(), await patchSettings(json({ settings: { aiEnabled: false } })), await onboard(json({}))]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: { code: "unauthorized", message: "Authentication required" } });
    }
  });

  it("returns 403 for a signed-in user with no practice", async () => {
    scenario.user = { id: "u1", email: "a@b.co" };
    const res = await getSettings();
    expect(res.status).toBe(403);
  });

  it("returns 403 when a receptionist tries to change settings (needs practice.manage)", async () => {
    scenario.user = { id: "u1", email: "a@b.co" };
    scenario.practices = [PRACTICE];
    scenario.member = { id: "m1", role: "receptionist", all_locations: true };
    const res = await patchSettings(json({ settings: { aiEnabled: false } }));
    expect(res.status).toBe(403);
  });

  it("refuses a dentist but allows a practice manager to change settings", async () => {
    scenario.user = { id: "u1", email: "a@b.co" };
    scenario.practices = [PRACTICE];
    scenario.member = { id: "m1", role: "dentist", all_locations: true };
    expect((await patchSettings(json({ settings: { aiEnabled: false } }))).status).toBe(403);
    scenario.member = { id: "m1", role: "practice_manager", all_locations: true };
    expect((await patchSettings(json({ settings: { aiEnabled: false } }))).status).toBe(200);
  });
});

const practice = { practiceName: "Elm Street Dental", ownerName: "Sam", addressLine1: "1 High St", city: "London", postcode: "SW1A 1AA" };
const created = { organisation_id: "org-1", practice_id: "new-practice-id", location_id: "loc-1" };
const postcodeService = (result: boolean | "down") =>
  vi.stubGlobal("fetch", vi.fn(async () => { if (result === "down") throw new Error("offline"); return Response.json({ result }); }));

describe("onboarding input handling", () => {
  beforeEach(() => { scenario.user = { id: "u1", email: "a@b.co" }; postcodeService(true); });
  afterEach(() => vi.unstubAllGlobals());

  it("returns 422 with field details for invalid input", async () => {
    const res = await onboard(json({ practiceName: "", ownerName: "" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("validation_error");
    expect(body.error.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(["practiceName", "addressLine1", "ownerName"]));
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed JSON", async () => {
    const res = await onboard(new Request("http://x", { method: "POST", body: "{not json" }));
    expect(res.status).toBe(400);
  });

  it("never forwards a client-supplied practice or organisation id and returns 201 on success", async () => {
    rpc.mockResolvedValue({ data: created, error: null });
    const res = await onboard(json({ ...practice, practice_id: "evil", organisation_id: "evil" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { organisationId: "org-1", practiceId: "new-practice-id", locationId: "loc-1" } });
    expect(JSON.stringify(rpc.mock.calls[0])).not.toContain("evil");
    // a blank group name defaults to the practice name
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_organisation_name: "Elm Street Dental", p_practice_name: "Elm Street Dental" });
  });

  it("uses the group name when one is given", async () => {
    rpc.mockResolvedValue({ data: created, error: null });
    await onboard(json({ ...practice, organisationName: "Elm Dental Group" }));
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_organisation_name: "Elm Dental Group", p_practice_name: "Elm Street Dental" });
  });

  it("rejects a postcode that does not exist with 422 and never calls the database", async () => {
    postcodeService(false);
    const res = await onboard(json(practice));
    expect(res.status).toBe(422);
    expect((await res.json()).error.details[0].path).toBe("postcode");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("still onboards when the postcode service is down (fails open)", async () => {
    postcodeService("down");
    rpc.mockResolvedValue({ data: created, error: null });
    expect((await onboard(json(practice))).status).toBe(201);
  });

  it("rejects non-UK phone numbers and passes E.164 to the database", async () => {
    expect((await onboard(json({ ...practice, phone: "+1 202 555 0123" }))).status).toBe(422);
    rpc.mockResolvedValue({ data: created, error: null });
    await onboard(json({ ...practice, phone: "020 7946 0958" }));
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_phone: "+442079460958", p_postcode: "SW1A 1AA", p_address_line1: "1 High St" });
  });

  it("maps 'already belongs to an organisation' to 409", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "dup" } });
    const res = await onboard(json(practice));
    expect(res.status).toBe(409);
  });

  it("hides unexpected errors behind a generic 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "secret db detail" } });
    const res = await onboard(json(practice));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret db detail");
  });
});
