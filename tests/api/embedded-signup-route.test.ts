import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";

const upsert = vi.fn(async (..._a: unknown[]) => ({ error: null as null | { message: string } }));
let existing: { practice_id: string } | null = null;
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q; q.eq = () => q; q.upsert = upsert;
      q.maybeSingle = async () => ({ data: existing, error: null });
      return q;
    },
  }),
}));
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

import { POST } from "@/app/api/onboarding/whatsapp/embedded/route";
import { ApiError } from "@/lib/api/errors";

const body = { code: "AQD-one-time-code-123", phoneNumberId: "109876543210987", wabaId: "555000111222" };
const call = (b: unknown) => POST(new Request("http://x", { method: "POST", body: JSON.stringify(b) }));

function fakeMeta(over: Partial<Record<string, { status: number; body: unknown }>> = {}) {
  const d: Record<string, { status: number; body: unknown }> = {
    "oauth/access_token": { status: 200, body: { access_token: "BUSINESS_TOKEN_123" } },
    "?fields": { status: 200, body: { display_phone_number: "+44 7912 345678" } },
    subscribed_apps: { status: 200, body: { success: true } },
    register: { status: 200, body: { success: true } },
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const k = Object.keys(d).find((x) => url.includes(x))!;
    const r = over[k] ?? d[k];
    return new Response(JSON.stringify(r.body), { status: r.status });
  }));
}

beforeEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks(); upsert.mockClear(); existing = null;
  vi.stubEnv("WHATSAPP_MODE", "live");
  vi.stubEnv("NEXT_PUBLIC_META_APP_ID", "1234567890");
  vi.stubEnv("NEXT_PUBLIC_META_CONFIG_ID", "999");
  vi.stubEnv("WHATSAPP_APP_SECRET", "app-secret-xyz");
  vi.stubEnv("WHATSAPP_TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  requirePracticeContext.mockReset();
  requirePracticeContext.mockResolvedValue({ practiceId: "practice-1", role: "organisation_owner", user: { id: "u1" } });
  fakeMeta();
});

describe("POST /api/onboarding/whatsapp/embedded", () => {
  it("requires the integrations.manage permission", async () => {
    requirePracticeContext.mockRejectedValue(new ApiError(403, "forbidden", "no"));
    expect((await call(body)).status).toBe(403);
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "integrations.manage" });
  });

  it("answers 400 when one-click connect is not configured (mock mode or missing ids)", async () => {
    vi.stubEnv("WHATSAPP_MODE", "mock");
    const res = await call(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("embedded_signup_unavailable");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("validates the payload", async () => {
    expect((await call({ code: "x", phoneNumberId: "abc", wabaId: "1" })).status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("saves a verified, connected account with encrypted token and PIN, and returns neither", async () => {
    const res = await call(body);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data).toMatchObject({ status: "connected", verified: true, displayPhoneNumber: "+44 7912 345678" });
    expect(JSON.stringify(json)).not.toContain("BUSINESS_TOKEN_123");

    const saved = upsert.mock.calls[0][0] as Record<string, string>;
    expect(saved).toMatchObject({ practice_id: "practice-1", phone_number_id: body.phoneNumberId, waba_id: body.wabaId, status: "connected", connected_via: "embedded_signup" });
    expect(saved.access_token_encrypted).toMatch(/^v1:/);
    expect(saved.registration_pin_encrypted).toMatch(/^v1:/);
    expect(JSON.stringify(saved)).not.toContain("BUSINESS_TOKEN_123");
  });

  it("refuses a number that already belongs to another practice, before calling Meta", async () => {
    existing = { practice_id: "someone-else" };
    expect((await call(body)).status).toBe(409);
    expect(fetch).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("saves nothing when the token cannot reach the claimed number (spoofed ids)", async () => {
    fakeMeta({ "?fields": { status: 400, body: { error: { code: 100, message: "Unsupported get request" } } } });
    const res = await call(body);
    expect(res.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("returns 502 and saves nothing when Meta cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect((await call(body)).status).toBe(502);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("connects but records a note when only the registration step failed", async () => {
    fakeMeta({ register: { status: 400, body: { error: { code: 133005, message: "PIN mismatch" } } } });
    const res = await call(body);
    expect(res.status).toBe(201);
    expect((await res.json()).data.note).toMatch(/registration/i);
    expect((upsert.mock.calls[0][0] as Record<string, string>).last_error).toMatch(/registration/i);
  });
});
