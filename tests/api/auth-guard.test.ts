import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Replace the cookie-bound Supabase client so route handlers can run outside Next.
const state: { user: { id: string; email: string } | null; membership: { salon_id: string; role: string } | null } = { user: null, membership: null };
const rpc = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: state.user }, error: state.user ? null : { message: "no session" } }) },
    rpc,
    from: () => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit", "update"]) q[m] = () => q;
      q.maybeSingle = async () => ({ data: state.membership, error: null });
      return q;
    },
  }),
}));

import { GET as getSummary } from "@/app/api/dashboard/summary/route";
import { GET as getSettings, PATCH as patchSettings } from "@/app/api/settings/route";
import { POST as onboard } from "@/app/api/onboarding/salon/route";

const json = (body: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });

beforeEach(() => { state.user = null; state.membership = null; rpc.mockReset(); });

describe("API authentication", () => {
  it("rejects unauthenticated requests with 401 and the standard error envelope", async () => {
    for (const res of [await getSummary(), await getSettings(), await patchSettings(json({ settings: { aiEnabled: false } })), await onboard(json({}))]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: { code: "unauthorized", message: "Authentication required" } });
    }
  });

  it("returns 403 for a signed-in user with no salon", async () => {
    state.user = { id: "u1", email: "a@b.co" };
    const res = await getSettings();
    expect(res.status).toBe(403);
  });

  it("returns 403 when a staff member tries to change settings", async () => {
    state.user = { id: "u1", email: "a@b.co" };
    state.membership = { salon_id: "s1", role: "staff" };
    const res = await patchSettings(json({ settings: { aiEnabled: false } }));
    expect(res.status).toBe(403);
  });
});

const salon = { name: "Glow", category: "nails", ownerName: "Sam", addressLine1: "1 High St", city: "London", postcode: "SW1A 1AA" };
const postcodeService = (result: boolean | "down") =>
  vi.stubGlobal("fetch", vi.fn(async () => { if (result === "down") throw new Error("offline"); return Response.json({ result }); }));

describe("onboarding input handling", () => {
  beforeEach(() => { state.user = { id: "u1", email: "a@b.co" }; postcodeService(true); });
  afterEach(() => vi.unstubAllGlobals());

  it("returns 422 with field details for invalid input", async () => {
    const res = await onboard(json({ name: "", category: "nope", ownerName: "" }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.code).toBe("validation_error");
    expect(body.error.details.map((d: { path: string }) => d.path)).toEqual(expect.arrayContaining(["name", "category", "ownerName"]));
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed JSON", async () => {
    const res = await onboard(new Request("http://x", { method: "POST", body: "{not json" }));
    expect(res.status).toBe(400);
  });

  it("never forwards a client-supplied salon id and returns 201 on success", async () => {
    rpc.mockResolvedValue({ data: "new-salon-id", error: null });
    const res = await onboard(json({ ...salon, salon_id: "evil" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { salonId: "new-salon-id" } });
    expect(JSON.stringify(rpc.mock.calls[0])).not.toContain("evil");
  });

  it("rejects a postcode that does not exist with 422 and never calls the database", async () => {
    postcodeService(false);
    const res = await onboard(json(salon));
    expect(res.status).toBe(422);
    expect((await res.json()).error.details[0].path).toBe("postcode");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("still onboards when the postcode service is down (fails open)", async () => {
    postcodeService("down");
    rpc.mockResolvedValue({ data: "id", error: null });
    expect((await onboard(json(salon))).status).toBe(201);
  });

  it("rejects non-UK phone numbers and passes E.164 to the database", async () => {
    expect((await onboard(json({ ...salon, phone: "+1 202 555 0123" }))).status).toBe(422);
    rpc.mockResolvedValue({ data: "id", error: null });
    await onboard(json({ ...salon, phone: "020 7946 0958" }));
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_phone: "+442079460958", p_postcode: "SW1A 1AA", p_address_line1: "1 High St" });
  });

  it("maps 'already has a salon' to 409", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "dup" } });
    const res = await onboard(json(salon));
    expect(res.status).toBe(409);
  });

  it("hides unexpected errors behind a generic 500", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "secret db detail" } });
    const res = await onboard(json(salon));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret db detail");
  });
});
