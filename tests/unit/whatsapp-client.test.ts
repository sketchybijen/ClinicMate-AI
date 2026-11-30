import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_ID_PREFIX, WhatsAppSendError, classifyGraphError, sendTextMessage, verifyCredentials } from "@/lib/whatsapp/client";

const input = { phoneNumberId: "109876543210987", accessToken: "tok_abcdefghijklmnopqrstuvwxyz", to: "447912345678", body: "Hello" };

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("mock mode (default)", () => {
  it("never calls the network and returns an id marked as simulated", async () => {
    vi.stubEnv("WHATSAPP_MODE", "mock");
    vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const r = await sendTextMessage(input);
    expect(r.mode).toBe("mock");
    expect(r.messageId.startsWith(MOCK_ID_PREFIX)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("live mode", () => {
  beforeEach(() => { vi.stubEnv("WHATSAPP_MODE", "live"); vi.stubEnv("WHATSAPP_GRAPH_VERSION", "v21.0"); });
  const respond = (status: number, body: unknown) => { const f = vi.fn(async (..._a: unknown[]) => new Response(JSON.stringify(body), { status })); vi.stubGlobal("fetch", f); return f; };

  it("posts the documented request shape with the bearer token", async () => {
    const f = respond(200, { messages: [{ id: "wamid.LIVE1" }] });
    const r = await sendTextMessage(input);
    expect(r).toEqual({ messageId: "wamid.LIVE1", mode: "live" });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://graph.facebook.com/v21.0/109876543210987/messages");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${input.accessToken}`);
    expect(JSON.parse(init.body as string)).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "447912345678", type: "text", text: { preview_url: false, body: "Hello" },
    });
  });

  it.each([
    [400, 131047, "window_closed", false],
    [401, 190, "auth", false],
    [429, 130429, "rate_limit", true],
    [400, 131056, "rate_limit", true],
    [500, 131000, "server", true],
    [503, undefined, "server", true],
    [400, 131026, "invalid_recipient", false],
    [400, 100, "other", false],
  ])("classifies HTTP %i / code %s as %s (retryable: %s)", async (status, code, kind, retryable) => {
    respond(status, { error: { message: "boom", code } });
    const err = await sendTextMessage(input).catch((e) => e);
    expect(err).toBeInstanceOf(WhatsAppSendError);
    expect(err).toMatchObject({ kind, retryable });
  });

  it("treats a 200 without a message id as a failure, not a success", async () => {
    respond(200, { messages: [] });
    await expect(sendTextMessage(input)).rejects.toBeInstanceOf(WhatsAppSendError);
  });

  it("treats network errors and timeouts as retryable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("socket hang up"); }));
    expect(await sendTextMessage(input).catch((e) => e)).toMatchObject({ kind: "network", retryable: true });
  });

  it("does not leak the access token into error messages", async () => {
    respond(400, { error: { message: "Invalid", code: 100 } });
    const err = await sendTextMessage(input).then(() => null, (e: Error) => e);
    expect(err?.message).toBeTruthy();
    expect(err?.message).not.toContain(input.accessToken);
  });

  it("verifies credentials by reading the number profile", async () => {
    const f = respond(200, { display_phone_number: "+1 555-000-1111", verified_name: "Elm Street Dental" });
    expect(await verifyCredentials(input.phoneNumberId, input.accessToken)).toEqual({ displayPhoneNumber: "+1 555-000-1111", verifiedName: "Elm Street Dental" });
    expect((f.mock.calls[0] as [string])[0]).toContain("fields=display_phone_number,verified_name");
    respond(401, { error: { message: "Expired", code: 190 } });
    expect(await verifyCredentials(input.phoneNumberId, "x").catch((e) => e)).toMatchObject({ kind: "auth", retryable: false });
  });
});

describe("classifyGraphError", () => {
  it("falls back to the HTTP status when Meta gives no body", () => {
    expect(classifyGraphError(502, null)).toMatchObject({ retryable: true, kind: "server" });
    expect(classifyGraphError(400, null)).toMatchObject({ retryable: false, kind: "other" });
  });
});
