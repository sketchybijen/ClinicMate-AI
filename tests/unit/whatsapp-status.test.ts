import { describe, expect, it } from "vitest";
import { describeConnection } from "@/lib/whatsapp/status";

describe("connection status wording", () => {
  it("says not connected when there is no account", () => {
    expect(describeConnection(null, "mock")).toMatchObject({ label: "Not connected", tone: "neutral" });
  });

  it("only shows a success state for a connection Meta verified", () => {
    expect(describeConnection({ status: "connected", last_error: null }, "live")).toMatchObject({ label: "Connected", tone: "success" });
    expect(describeConnection({ status: "pending", last_error: null }, "live").tone).toBe("warning");
    expect(describeConnection({ status: "pending", last_error: null }, "mock").tone).toBe("warning");
  });

  it("labels a mock-mode connection as simulated and unverified", () => {
    const v = describeConnection({ status: "pending", last_error: "Mock mode: credentials were not verified with Meta" }, "mock");
    expect(v.label).toBe("Saved, not verified");
    expect(v.description).toMatch(/simulated/i);
  });

  it("surfaces an error reason and handles disconnected or unknown states", () => {
    expect(describeConnection({ status: "error", last_error: "Token expired" }, "live")).toMatchObject({ tone: "danger", description: "Token expired" });
    expect(describeConnection({ status: "disconnected", last_error: null }, "live").label).toBe("Disconnected");
    expect(describeConnection({ status: "weird", last_error: null }, "live").label).toBe("Unknown");
  });
});
