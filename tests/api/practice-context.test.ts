import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeScenario } from "../helpers/fake-supabase";

/**
 * The server-side half of tenancy: how an API request's practice, role and location access are
 * derived, and why a client-supplied practice id (or cookie) can never grant access. The database
 * enforcement itself (RLS) is tested in tests/db/tenancy.test.ts against real SQL.
 */
const scenario: FakeScenario = { user: null };
const cookieJar = new Map<string, string>();
const setCookie = vi.fn((name: string, value: string, _opts?: unknown) => { cookieJar.set(name, value); });

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => fakeSupabase(() => scenario) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (cookieJar.has(n) ? { name: n, value: cookieJar.get(n) } : undefined), set: setCookie }),
}));

import { ACTIVE_PRACTICE_COOKIE, loadPracticeContext, requirePracticeContext } from "@/lib/api/auth";
import { POST as switchPractice } from "@/app/api/session/practice/route";

const USER = { id: "u1", email: "a@b.co" };
const P1 = { id: "11111111-1111-4111-8111-111111111111", organisation_id: "22222222-2222-4222-8222-222222222222", name: "Elm Street Dental" };
const P2 = { id: "33333333-3333-4333-8333-333333333333", organisation_id: "22222222-2222-4222-8222-222222222222", name: "Elm Street Orthodontics" };
const FOREIGN = "44444444-4444-4444-8444-444444444444";
const post = (body: unknown) => new Request("http://x/api/session/practice", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  scenario.user = USER; scenario.practices = [P1, P2]; scenario.organisationRole = null;
  scenario.member = { id: "m1", role: "receptionist", all_locations: true }; scenario.memberLocations = [];
  cookieJar.clear(); setCookie.mockClear();
});

describe("loadPracticeContext", () => {
  const load = (preferred?: string | null) => loadPracticeContext(fakeSupabase(() => scenario) as never, USER, preferred);

  it("returns null when the user can reach no practice (needs onboarding)", async () => {
    scenario.practices = [];
    expect(await load()).toBeNull();
  });

  it("uses the first accessible practice by default and lists all of them for the switcher", async () => {
    const ctx = await load();
    expect(ctx).toMatchObject({ practiceId: P1.id, organisationId: P1.organisation_id, role: "receptionist", locationAccess: { all: true } });
    expect(ctx?.practices.map((p) => p.id)).toEqual([P1.id, P2.id]);
  });

  it("honours a preferred practice that the user can reach", async () => {
    expect((await load(P2.id))?.practiceId).toBe(P2.id);
  });

  it("ignores a preferred practice the user cannot reach (spoofed id or cookie) and falls back", async () => {
    expect((await load(FOREIGN))?.practiceId).toBe(P1.id);
    expect((await load("not-even-a-uuid"))?.practiceId).toBe(P1.id);
  });

  it("an organisation owner's role is organisation_owner with access to every location", async () => {
    scenario.organisationRole = "organisation_owner"; scenario.member = null;
    expect(await load()).toMatchObject({ role: "organisation_owner", locationAccess: { all: true } });
  });

  it("a location-restricted member gets exactly their locations", async () => {
    scenario.member = { id: "m1", role: "dentist", all_locations: false };
    scenario.memberLocations = ["loc-1", "loc-2"];
    expect(await load()).toMatchObject({ role: "dentist", locationAccess: { all: false, locationIds: ["loc-1", "loc-2"] } });
  });

  it("returns null when the practice is visible but the user has no active membership or ownership", async () => {
    scenario.member = null; scenario.organisationRole = null;
    expect(await load()).toBeNull();
  });

  it("rejects an unknown role value coming back from the database", async () => {
    scenario.member = { id: "m1", role: "superuser", all_locations: true };
    expect(await load()).toBeNull();
  });
});

describe("requirePracticeContext", () => {
  it("is signed-out safe: 401", async () => {
    scenario.user = null;
    await expect(requirePracticeContext()).rejects.toMatchObject({ status: 401 });
  });

  it("enforces every listed permission, not just one", async () => {
    scenario.member = { id: "m1", role: "receptionist", all_locations: true };
    await expect(requirePracticeContext({ permission: "conversations.reply" })).resolves.toBeTruthy();
    await expect(requirePracticeContext({ permission: ["conversations.reply", "knowledge.publish"] })).rejects.toMatchObject({ status: 403 });
    await expect(requirePracticeContext({ permission: "knowledge.publish" })).rejects.toMatchObject({ status: 403 });
  });

  it("reads the active-practice cookie, but only as a preference", async () => {
    cookieJar.set(ACTIVE_PRACTICE_COOKIE, P2.id);
    expect((await requirePracticeContext()).practiceId).toBe(P2.id);
    cookieJar.set(ACTIVE_PRACTICE_COOKIE, FOREIGN);
    expect((await requirePracticeContext()).practiceId).toBe(P1.id);
  });

  it("never takes the practice from the request itself", async () => {
    // there is no parameter for it: the context is derived from the session and RLS only
    const ctx = await requirePracticeContext();
    expect(Object.keys(ctx)).toEqual(expect.arrayContaining(["organisationId", "practiceId", "role", "locationAccess", "practices"]));
  });
});

describe("POST /api/session/practice", () => {
  it("switches to a practice the user can reach and stores it in an httpOnly cookie", async () => {
    const res = await switchPractice(post({ practiceId: P2.id }));
    expect(res.status).toBe(200);
    expect(setCookie).toHaveBeenCalledWith(ACTIVE_PRACTICE_COOKIE, P2.id, expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/" }));
  });

  it("refuses a practice the user cannot reach and sets no cookie", async () => {
    const res = await switchPractice(post({ practiceId: FOREIGN }));
    expect(res.status).toBe(403);
    expect(setCookie).not.toHaveBeenCalled();
  });

  it("rejects malformed input with 422 and signed-out callers with 401", async () => {
    expect((await switchPractice(post({ practiceId: "nope" }))).status).toBe(422);
    expect((await switchPractice(post({}))).status).toBe(422);
    scenario.user = null;
    expect((await switchPractice(post({ practiceId: P1.id }))).status).toBe(401);
    expect(setCookie).not.toHaveBeenCalled();
  });
});
