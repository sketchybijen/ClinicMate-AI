import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";

const key = randomBytes(32).toString("base64");

describe("secret encryption", () => {
  it("round-trips a token", () => {
    const token = "EAAG-example-token";
    expect(decryptSecret(encryptSecret(token, key), key)).toBe(token);
  });

  it("never stores plaintext and uses a fresh IV each time", () => {
    const a = encryptSecret("same", key);
    const b = encryptSecret("same", key);
    expect(a).not.toContain("same");
    expect(a).not.toBe(b);
  });

  it("detects tampering", () => {
    const [v, iv, tag, ct] = encryptSecret("secret", key).split(":");
    const flipped = Buffer.from(ct, "base64");
    flipped[0] ^= 0xff;
    expect(() => decryptSecret([v, iv, tag, flipped.toString("base64")].join(":"), key)).toThrow();
  });

  it("fails with the wrong key", () => {
    const enc = encryptSecret("secret", key);
    expect(() => decryptSecret(enc, randomBytes(32).toString("base64"))).toThrow();
  });

  it("rejects a missing or short key", () => {
    expect(() => encryptSecret("x", "")).toThrow(/not set/);
    expect(() => encryptSecret("x", Buffer.from("short").toString("base64"))).toThrow(/32 bytes/);
  });
});
