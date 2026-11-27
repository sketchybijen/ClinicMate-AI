import { describe, expect, it } from "vitest";
import { centsToPounds, poundsToCents } from "@/lib/knowledge/money";

describe("prices typed as pounds", () => {
  it.each([["35", 3500], ["35.5", 3550], ["35.50", 3550], ["£35", 3500], ["£ 19.99", 1999], ["1,250", 125000], ["0", 0], ["0.05", 5], ["  42  ", 4200]])("%j -> %i pence", (input, cents) => {
    expect(poundsToCents(input)).toEqual({ ok: true, cents });
  });

  it("never loses a penny to floating point", () => {
    for (const p of ["19.99", "0.29", "1.15", "4.35", "8.2"]) {
      const r = poundsToCents(p);
      expect(r.ok && Number.isInteger(r.cents)).toBe(true);
    }
    expect(poundsToCents("19.99")).toEqual({ ok: true, cents: 1999 });
    expect(poundsToCents("4.35")).toEqual({ ok: true, cents: 435 });
  });

  it("treats blank as 'no price listed'", () => {
    expect(poundsToCents("")).toEqual({ ok: true, cents: null });
    expect(poundsToCents("   ")).toEqual({ ok: true, cents: null });
  });

  it.each(["abc", "-5", "35.999", "3 5", "£", "1e3", "35.", ".5"])("rejects %j", (input) => {
    expect(poundsToCents(input).ok).toBe(false);
  });

  it("formats pence for editing", () => {
    expect(centsToPounds(3500)).toBe("35");
    expect(centsToPounds(3550)).toBe("35.50");
    expect(centsToPounds(5)).toBe("0.05");
    expect(centsToPounds(null)).toBe("");
    expect(centsToPounds(undefined)).toBe("");
  });

  it("round-trips", () => {
    for (const cents of [0, 5, 99, 100, 1999, 3500, 3550, 999999]) {
      const r = poundsToCents(centsToPounds(cents));
      expect(r).toEqual({ ok: true, cents });
    }
  });
});
