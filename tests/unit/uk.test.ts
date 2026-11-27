import { afterEach, describe, expect, it, vi } from "vitest";
import { formatUkPhone, normalizeUkPhone, normalizeUkPostcode } from "@/lib/validation/uk";
import { checkPostcodeExists } from "@/lib/address/postcode";

describe("UK postcodes", () => {
  it.each([
    ["SW1A 1AA", "SW1A 1AA"], ["sw1a1aa", "SW1A 1AA"], ["  m1  1ae ", "M1 1AE"],
    ["B33 8TH", "B33 8TH"], ["CR2 6XH", "CR2 6XH"], ["DN55 1PT", "DN55 1PT"],
    ["EC1A 1BB", "EC1A 1BB"], ["W1A 0AX", "W1A 0AX"], ["GIR 0AA", "GIR 0AA"],
  ])("accepts and normalises %s", (input, expected) => {
    expect(normalizeUkPostcode(input)).toBe(expected);
  });

  it.each(["", "12345", "SW1A", "ABCDE FGH", "SW1A 1AAA", "Q1 1AA", "SW1A 1CC", "10001", "K1A 0B1"])(
    "rejects %j", (input) => { expect(normalizeUkPostcode(input)).toBeNull(); });
});

describe("UK phone numbers", () => {
  it.each([
    ["020 7946 0958", "+442079460958"], ["+44 20 7946 0958", "+442079460958"],
    ["0044 20 7946 0958", "+442079460958"], ["07912 345678", "+447912345678"],
    ["+447912345678", "+447912345678"], ["0161 496 0000", "+441614960000"],
    ["(020) 7946-0958", "+442079460958"],
  ])("accepts %s", (input, expected) => { expect(normalizeUkPhone(input)).toBe(expected); });

  it.each([
    "", "abc", "12345", "020 7946 095", "+1 202 555 0123", "+33 1 23 45 67 89",
    "0900 123 4567",          // premium rate
    "+44 1534 123456",        // Jersey, not mainland UK
    "07911 12345",            // too short
  ])("rejects %j", (input) => { expect(normalizeUkPhone(input)).toBeNull(); });

  it("formats for display", () => { expect(formatUkPhone("+442079460958")).toBe("020 7946 0958"); });
});

describe("postcode existence check", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (impl: () => Promise<Response>) => vi.stubGlobal("fetch", vi.fn(impl));

  it("reports exists / not_found from the service", async () => {
    stub(async () => Response.json({ status: 200, result: true }));
    expect(await checkPostcodeExists("SW1A 1AA")).toBe("exists");
    stub(async () => Response.json({ status: 200, result: false }));
    expect(await checkPostcodeExists("ZZ99 9ZZ")).toBe("not_found");
  });

  it("fails open when the service is down, errors, or answers oddly", async () => {
    stub(async () => { throw new Error("network"); });
    expect(await checkPostcodeExists("SW1A 1AA")).toBe("unavailable");
    stub(async () => new Response("boom", { status: 500 }));
    expect(await checkPostcodeExists("SW1A 1AA")).toBe("unavailable");
    stub(async () => Response.json({ nope: 1 }));
    expect(await checkPostcodeExists("SW1A 1AA")).toBe("unavailable");
  });

  it("sends only the postcode, URL-encoded", async () => {
    const f = vi.fn(async (_url: string) => Response.json({ result: true }));
    vi.stubGlobal("fetch", f);
    await checkPostcodeExists("SW1A 1AA");
    expect(f.mock.calls[0][0]).toBe("https://api.postcodes.io/postcodes/SW1A%201AA/validate");
  });
});
