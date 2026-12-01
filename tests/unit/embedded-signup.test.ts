import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EmbeddedSignupError, completeEmbeddedSignup, embeddedSignupConfig } from "@/lib/whatsapp/embedded-signup";

const config = { appId: "1234567890", configId: "999", appSecret: "app-secret-xyz", solutionId: null };
const input = { code: "AQD-one-time-code-123", phoneNumberId: "109876543210987", wabaId: "555000111222" };

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[];

/** Fake Meta. Routes by URL; override any route's response per test. */
function fakeMeta(overrides: Record<string, { status: number; body: unknown } | "throw"> = {}) {
  calls = [];
  const defaults: Record<string, { status: number; body: unknown }> = {
    "oauth/access_token": { status: 200, body: { access_token: "BUSINESS_TOKEN_123" } },
    "109876543210987?fields": { status: 200, body: { display_phone_number: "+44 7912 345678", verified_name: "Elm Street Dental" } },
    "subscribed_apps": { status: 200, body: { success: true } },
    "register": { status: 200, body: { success: true } },
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const key = Object.keys(defaults).find((k) => url.includes(k))!;
    calls.push({ url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined });
    const o = overrides[key];
    if (o === "throw") throw new Error("socket hang up");
    const r = o ?? defaults[key];
    return new Response(JSON.stringify(r.body), { status: r.status });
  }));
}

beforeEach(() => { vi.stubEnv("WHATSAPP_MODE", "live"); vi.stubEnv("WHATSAPP_GRAPH_VERSION", "v21.0"); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("embeddedSignupConfig", () => {
  it("is only available when fully configured and in live mode", () => {
    vi.stubEnv("NEXT_PUBLIC_META_APP_ID", "1"); vi.stubEnv("NEXT_PUBLIC_META_CONFIG_ID", "2"); vi.stubEnv("WHATSAPP_APP_SECRET", "s");
    expect(embeddedSignupConfig()).toEqual({ appId: "1", configId: "2", appSecret: "s", solutionId: null });
    vi.stubEnv("NEXT_PUBLIC_META_SOLUTION_ID", "sol-7");
    expect(embeddedSignupConfig()).toEqual({ appId: "1", configId: "2", appSecret: "s", solutionId: "sol-7" });
    vi.stubEnv("WHATSAPP_MODE", "mock");
    expect(embeddedSignupConfig()).toBeNull();
    vi.stubEnv("WHATSAPP_MODE", "live"); vi.stubEnv("NEXT_PUBLIC_META_CONFIG_ID", "");
    expect(embeddedSignupConfig()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_META_CONFIG_ID", "2"); vi.stubEnv("WHATSAPP_APP_SECRET", "");
    expect(embeddedSignupConfig()).toBeNull();
  });
});

describe("completeEmbeddedSignup (against a faked Meta)", () => {
  it("exchanges the code, verifies the number, subscribes the app, registers, in that order", async () => {
    fakeMeta();
    const r = await completeEmbeddedSignup(input, config);
    expect(calls.map((c) => c.url.replace("https://graph.facebook.com/v21.0/", "").split("?")[0])).toEqual([
      "oauth/access_token", "109876543210987", "555000111222/subscribed_apps", "109876543210987/register",
    ]);
    expect(r).toMatchObject({ accessToken: "BUSINESS_TOKEN_123", displayPhoneNumber: "+44 7912 345678", verifiedName: "Elm Street Dental", note: null });
    expect(r.registrationPin).toMatch(/^\d{6}$/);
  });

  it("sends the app credentials and code to the token exchange, and the bearer token afterwards", async () => {
    fakeMeta();
    await completeEmbeddedSignup(input, config);
    const q = new URL(calls[0].url).searchParams;
    expect(Object.fromEntries(q)).toEqual({ client_id: "1234567890", client_secret: "app-secret-xyz", code: input.code });
    expect(calls[1].headers.Authorization).toBe("Bearer BUSINESS_TOKEN_123");
    expect(calls[2].headers.Authorization).toBe("Bearer BUSINESS_TOKEN_123");
    expect(calls[3].body).toMatchObject({ messaging_product: "whatsapp", pin: expect.stringMatching(/^\d{6}$/) });
  });

  it("rejects a number the token cannot reach (spoofed ids) and does nothing further", async () => {
    fakeMeta({ "109876543210987?fields": { status: 400, body: { error: { code: 100, message: "Unsupported get request" } } } });
    const err = await completeEmbeddedSignup(input, config).catch((e) => e);
    expect(err).toBeInstanceOf(EmbeddedSignupError);
    expect(err).toMatchObject({ step: "verify", retryable: false });
    expect(calls.some((c) => c.url.includes("subscribed_apps") || c.url.includes("register"))).toBe(false);
  });

  it("fails at the exchange step for an invalid or already-used code", async () => {
    fakeMeta({ "oauth/access_token": { status: 400, body: { error: { code: 100, message: "Invalid verification code format." } } } });
    expect(await completeEmbeddedSignup(input, config).catch((e) => e)).toMatchObject({ step: "exchange", retryable: false });
    expect(calls).toHaveLength(1);
  });

  it("treats a token response without a token as a failure", async () => {
    fakeMeta({ "oauth/access_token": { status: 200, body: {} } });
    expect(await completeEmbeddedSignup(input, config).catch((e) => e)).toMatchObject({ step: "exchange" });
  });

  it("fails when subscribing to webhooks fails (otherwise the number would connect but stay silent)", async () => {
    fakeMeta({ subscribed_apps: { status: 403, body: { error: { code: 200, message: "permissions" } } } });
    expect(await completeEmbeddedSignup(input, config).catch((e) => e)).toMatchObject({ step: "subscribe" });
    expect(calls.some((c) => c.url.includes("register"))).toBe(false);
  });

  it("also fails when Meta answers 200 with success:false", async () => {
    fakeMeta({ subscribed_apps: { status: 200, body: { success: false } } });
    expect(await completeEmbeddedSignup(input, config).catch((e) => e)).toBeInstanceOf(EmbeddedSignupError);
  });

  it("still connects when registration fails, and records why", async () => {
    fakeMeta({ register: { status: 400, body: { error: { code: 133005, message: "Two-step verification PIN mismatch" } } } });
    const r = await completeEmbeddedSignup(input, config);
    expect(r.accessToken).toBe("BUSINESS_TOKEN_123");
    expect(r.note).toMatch(/registration step did not complete/i);
  });

  it("marks network failures as retryable", async () => {
    fakeMeta({ "oauth/access_token": "throw" });
    expect(await completeEmbeddedSignup(input, config).catch((e) => e)).toMatchObject({ step: "exchange", retryable: true });
  });

  it("never puts the app secret, token or code in an error message", async () => {
    fakeMeta({ "oauth/access_token": { status: 400, body: { error: { code: 100, message: "bad" } } } });
    const err = await completeEmbeddedSignup(input, config).then(() => null, (e: Error) => e);
    expect(err?.message).toBeTruthy();
    for (const secret of [config.appSecret, input.code]) expect(err?.message).not.toContain(secret);
  });
});
