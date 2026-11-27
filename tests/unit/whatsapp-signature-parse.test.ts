import { describe, expect, it } from "vitest";
import { safeEqual, signWebhookBody, verifyWebhookSignature } from "@/lib/whatsapp/signature";
import { parseWebhookPayload } from "@/lib/whatsapp/parse";
import { isWithinServiceWindow, serviceWindowClosesAt } from "@/lib/whatsapp/window";
import { inboundTextPayload, statusPayload } from "../helpers/whatsapp-fixtures";

const SECRET = "app-secret-123";

describe("webhook signature", () => {
  const body = JSON.stringify(inboundTextPayload());

  it("accepts a correctly signed body", () => {
    expect(verifyWebhookSignature(body, signWebhookBody(body, SECRET), SECRET)).toBe(true);
  });

  it("rejects wrong secret, tampered body, missing/malformed headers", () => {
    const sig = signWebhookBody(body, SECRET);
    expect(verifyWebhookSignature(body, signWebhookBody(body, "other"), SECRET)).toBe(false);
    expect(verifyWebhookSignature(body + " ", sig, SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, null, SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, "", SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, sig.replace("sha256=", "sha1="), SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, "sha256=zzzz", SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, "sha256=", SECRET)).toBe(false);
    expect(verifyWebhookSignature(body, sig, "")).toBe(false);
  });

  it("safeEqual compares strings without length errors", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("webhook parsing", () => {
  it("extracts a text message with customer name, number and time", () => {
    const [e] = parseWebhookPayload(inboundTextPayload({ ts: 1_700_000_000 }));
    expect(e).toMatchObject({
      kind: "message", phoneNumberId: "109876543210987", waId: "447912345678", profileName: "Jo Bloggs",
      messageId: "wamid.HBgLTEST1", type: "text", body: "Hi, how much is a gel manicure?",
    });
    expect((e as { timestamp: Date }).timestamp.toISOString()).toBe("2023-11-14T22:13:20.000Z");
  });

  it("extracts delivery statuses, including failure reasons", () => {
    const [e] = parseWebhookPayload(statusPayload({ status: "failed", errors: [{ code: 131047, title: "Re-engagement message" }] }));
    expect(e).toMatchObject({ kind: "status", status: "failed", messageId: "wamid.OUT1", errorMessage: "131047: Re-engagement message" });
  });

  it("reads button and interactive replies as text", () => {
    const p = inboundTextPayload();
    const msg = p.entry[0].changes[0].value.messages[0] as Record<string, unknown>;
    delete msg.text; msg.type = "interactive"; msg.interactive = { button_reply: { title: "Book now" } };
    expect((parseWebhookPayload(p)[0] as { body: string }).body).toBe("Book now");
  });

  it("keeps non-text messages with no body", () => {
    const p = inboundTextPayload();
    const msg = p.entry[0].changes[0].value.messages[0] as Record<string, unknown>;
    delete msg.text; msg.type = "image";
    expect(parseWebhookPayload(p)[0]).toMatchObject({ type: "image", body: null });
  });

  it("strips non-digits from the customer number", () => {
    expect(parseWebhookPayload(inboundTextPayload({ from: "+44 7912 345678" }))[0]).toMatchObject({ waId: "447912345678" });
  });

  it("skips unknown statuses, junk, wrong object types and malformed entries without throwing", () => {
    expect(parseWebhookPayload(statusPayload({ status: "deleted" }))).toEqual([]);
    expect(parseWebhookPayload(null)).toEqual([]);
    expect(parseWebhookPayload("nope")).toEqual([]);
    expect(parseWebhookPayload({ object: "page", entry: [] })).toEqual([]);
    expect(parseWebhookPayload({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { no: "metadata" } }] }] })).toEqual([]);
    expect(parseWebhookPayload({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { metadata: { phone_number_id: "1" }, messages: [{ nope: true }, 5] } }] }] })).toEqual([]);
  });

  it("parses several messages across entries", () => {
    const a = inboundTextPayload({ wamid: "wamid.A" });
    const b = inboundTextPayload({ wamid: "wamid.B", phoneNumberId: "222" });
    a.entry.push(...b.entry);
    expect(parseWebhookPayload(a).map((e) => (e as { messageId: string }).messageId)).toEqual(["wamid.A", "wamid.B"]);
  });
});

describe("24-hour service window", () => {
  const now = new Date("2026-05-02T12:00:00Z");
  it("is open within 24h and closed after", () => {
    expect(isWithinServiceWindow("2026-05-01T12:00:01Z", now)).toBe(true);
    expect(isWithinServiceWindow("2026-05-01T12:00:00Z", now)).toBe(false);
    expect(isWithinServiceWindow("2026-04-20T12:00:00Z", now)).toBe(false);
  });
  it("is closed when the customer never messaged or the date is invalid", () => {
    expect(isWithinServiceWindow(null, now)).toBe(false);
    expect(isWithinServiceWindow("garbage", now)).toBe(false);
  });
  it("reports when the window closes", () => {
    expect(serviceWindowClosesAt("2026-05-01T12:00:00Z")?.toISOString()).toBe("2026-05-02T12:00:00.000Z");
    expect(serviceWindowClosesAt(null)).toBeNull();
  });
});
