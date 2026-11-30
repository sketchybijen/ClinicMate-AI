import { describe, expect, it } from "vitest";
import { addDays, formatDateLong, isAcceptableRequestDate, isValidIsoDate, normalizeTimeValue, parseRequestedDate, parseRequestedTime, todayInTimezone, weekdayOf } from "@/lib/ai/dates";

// Friday 5 June 2026
const TODAY = "2026-06-05";

describe("date arithmetic", () => {
  it("adds days across months and years, and knows the weekday", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(weekdayOf(TODAY)).toBe(5);
    expect(formatDateLong("2026-06-12")).toBe("Friday 12 June 2026");
  });
  it("validates real dates only", () => {
    expect(isValidIsoDate("2026-02-30")).toBe(false);
    expect(isValidIsoDate("2026-13-01")).toBe(false);
    expect(isValidIsoDate("06/05/2026")).toBe(false);
    expect(isValidIsoDate("2026-06-05")).toBe(true);
  });
  it("accepts today..one year ahead, rejects the past and the far future", () => {
    expect(isAcceptableRequestDate("2026-06-05", TODAY)).toBe(true);
    expect(isAcceptableRequestDate("2026-06-04", TODAY)).toBe(false);
    expect(isAcceptableRequestDate("2027-06-06", TODAY)).toBe(true);
    expect(isAcceptableRequestDate("2027-09-01", TODAY)).toBe(false);
  });
  it("uses the practice's timezone for 'today'", () => {
    const lateUtc = new Date("2026-06-05T23:30:00Z");
    expect(todayInTimezone(lateUtc, "Europe/London")).toBe("2026-06-06"); // BST is UTC+1
    expect(todayInTimezone(lateUtc, "UTC")).toBe("2026-06-05");
    expect(todayInTimezone(lateUtc, "Not/AZone")).toBe("2026-06-05");
  });
});

describe("parseRequestedDate", () => {
  it.each([
    ["tomorrow please", "2026-06-06"], ["today", "2026-06-05"], ["the day after tomorrow", "2026-06-07"],
    ["next friday", "2026-06-12"], ["on Saturday", "2026-06-06"], ["can I do tues", "2026-06-09"], ["thurs", "2026-06-11"],
    ["12 March", "2027-03-12"], ["the 20th of June", "2026-06-20"], ["June 20th", "2026-06-20"], ["20 jun 2026", "2026-06-20"],
    ["20/06", "2026-06-20"], ["20/06/2026", "2026-06-20"], ["20/06/26", "2026-06-20"], ["2026-07-01", "2026-07-01"],
  ])("reads %j as %s", (text, expected) => { expect(parseRequestedDate(text, TODAY)).toBe(expected); });

  it("treats a bare weekday that is today as next week, never in the past", () => {
    expect(parseRequestedDate("friday", TODAY)).toBe("2026-06-12");
  });
  it.each(["sometime soon", "whenever", "", "31 February", "2026-06-01", "1st January 2020"])("returns null for %j", (text) => {
    expect(parseRequestedDate(text, TODAY)).toBeNull();
  });
});

describe("parseRequestedTime", () => {
  it.each([
    ["2pm", "14:00"], ["2 pm", "14:00"], ["10am", "10:00"], ["12am", "00:00"], ["12pm", "12:00"], ["2:30pm", "14:30"], ["2.30 pm", "14:30"],
    ["14:30", "14:30"], ["at 09:15", "09:15"], ["noon", "12:00"], ["in the afternoon", "afternoon"], ["morning would be great", "morning"],
  ])("reads %j as %s", (text, expected) => { expect(parseRequestedTime(text)).toBe(expected); });
  it.each(["", "later", "25:00", "13pm", "0pm"])("returns null for %j", (text) => { expect(parseRequestedTime(text)).toBeNull(); });
});

describe("normalizeTimeValue (model-supplied)", () => {
  it("normalises clock times and keeps short plain preferences", () => {
    expect(normalizeTimeValue("9:05")).toBe("09:05");
    expect(normalizeTimeValue("after 5pm")).toBe("17:00");
    expect(normalizeTimeValue("any time after lunch")).toBe("any time after lunch");
  });
  it("rejects markup and absurdly long text", () => {
    expect(normalizeTimeValue("<script>alert(1)</script>")).toBeNull();
    expect(normalizeTimeValue("x".repeat(80))).toBeNull();
  });
});
