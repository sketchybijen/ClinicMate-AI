import { describe, it, expect, vi } from "vitest";
import { classifyResendError, EmailSendError, mockEmailProvider, isMockEmailId, type EmailProvider } from "@/lib/email/client";
import { inboundToken, parseAddress, parseEmailEvent, signSvix, toPlainText, verifySvixSignature } from "@/lib/email/inbound";
import { deliverOutboundEmail, replySubject, type EmailDeliveryContext, type EmailDeliveryStore } from "@/lib/email/delivery";
import { renderTemplate, unknownPlaceholders } from "@/lib/inbox/templates";
import { emailAccountSchema, replyV2Schema, templateCreateSchema, templateUpdateSchema } from "@/lib/validation/inbox";

const SECRET = "whsec_" + Buffer.from("test-secret-key-0123456789").toString("base64");

describe("svix webhook signature", () => {
  const body = JSON.stringify({ type: "email.received", data: {} });
  const now = 1_800_000_000_000;
  const ts = String(Math.floor(now / 1000));
  const sig = signSvix(body, "msg_1", ts, SECRET);

  it("accepts a correct signature, including when several are listed", () => {
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, SECRET, now)).toBe(true);
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: `v1,AAAA ${sig}` }, SECRET, now)).toBe(true);
  });
  it("rejects tampered bodies, ids, timestamps, wrong secrets and missing pieces", () => {
    expect(verifySvixSignature(body + " ", { id: "msg_1", timestamp: ts, signature: sig }, SECRET, now)).toBe(false);
    expect(verifySvixSignature(body, { id: "msg_2", timestamp: ts, signature: sig }, SECRET, now)).toBe(false);
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, "whsec_" + Buffer.from("other").toString("base64"), now)).toBe(false);
    expect(verifySvixSignature(body, { id: null, timestamp: ts, signature: sig }, SECRET, now)).toBe(false);
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: "v2," + sig.slice(3) }, SECRET, now)).toBe(false);
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, "", now)).toBe(false);
  });
  it("rejects replays outside the 5-minute tolerance, either direction", () => {
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, SECRET, now + 6 * 60_000)).toBe(false);
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, SECRET, now - 6 * 60_000)).toBe(false);
    expect(verifySvixSignature(body, { id: "msg_1", timestamp: "not-a-number", signature: sig }, SECRET, now)).toBe(false);
  });
});

describe("inbound parsing", () => {
  it("parses addresses", () => {
    expect(parseAddress('"Alice Synthetic" <Alice@Example.COM>')).toEqual({ email: "alice@example.com", name: "Alice Synthetic" });
    expect(parseAddress("bob@example.com")).toEqual({ email: "bob@example.com", name: null });
    expect(parseAddress("not an address")).toEqual({ email: null, name: null });
  });
  it("extracts the routing token from the recipient only when it is 32 hex characters", () => {
    const token = "0123456789abcdef0123456789abcdef";
    expect(inboundToken(`${token}@inbound.example.com`)).toBe(token);
    expect(inboundToken(`${token.toUpperCase()}+tag@inbound.example.com`)).toBe(token);
    expect(inboundToken("reception@example.com")).toBeNull();
    expect(inboundToken(`${token}0@x.co`)).toBeNull();
  });
  it("plain text: strips HTML, quoted replies and long bodies", () => {
    expect(toPlainText("Hello\n\nOn Tue, 1 Dec 2026 at 10:00, Elm Street <a@b.co> wrote:\n> earlier text", null)).toBe("Hello");
    expect(toPlainText(null, "<p>Hi &amp; welcome</p><script>alert(1)</script><br>Bye")).toBe("Hi & welcome\n\nBye");
    expect(toPlainText("Line one\n> quoted line\nLine two", null)).toBe("Line one\nLine two");
    expect(toPlainText("x".repeat(30_000), null)).toHaveLength(20_000);
  });
  const token = "0123456789abcdef0123456789abcdef";
  it("maps a received event, and ignores malformed ones without throwing", () => {
    const e = parseEmailEvent({ type: "email.received", data: { from: "A <a@example.com>", to: [`${token}@in.example.com`], subject: "Hi", message_id: "<m1@x>", text: "Hello" } }, "evt1");
    expect(e).toMatchObject({ type: "received", eventId: "recv:evt1", email: { fromEmail: "a@example.com", fromName: "A", subject: "Hi", messageId: "<m1@x>", text: "Hello" } });
    for (const bad of [null, {}, { type: "email.received", data: {} }, { type: "email.received", data: { from: "nope", to: ["a@b.co"], message_id: "x" } }, { type: "email.other", data: { x: 1 } }, "string"]) {
      expect(parseEmailEvent(bad, "e")).toEqual({ type: "ignored" });
    }
  });
  it("maps delivery events", () => {
    expect(parseEmailEvent({ type: "email.bounced", data: { email_id: "em_1", to: ["p@example.com"], bounce: { message: "mailbox full" } } }, "e2"))
      .toEqual({ type: "status", eventId: "status:e2", status: "bounced", emailId: "em_1", recipient: "p@example.com", error: "mailbox full" });
    expect(parseEmailEvent({ type: "email.complained", data: { email_id: "em_2" } }, "e3")).toMatchObject({ status: "complained", recipient: null });
    expect(parseEmailEvent({ type: "email.delivered", data: {} }, "e4")).toEqual({ type: "ignored" });
  });
});

describe("email provider", () => {
  it("the mock provider never sends anything and marks its ids", async () => {
    const r = await mockEmailProvider.send({ from: "a <a@b.co>", to: "c@d.co", subject: "s", text: "t" });
    expect(isMockEmailId(r.messageId)).toBe(true);
    expect(await mockEmailProvider.domainStatus("b.co")).toBe("verified");
  });
  it("classifies provider errors into retry decisions", () => {
    expect(classifyResendError(429, null)).toMatchObject({ retryable: true, kind: "rate_limit" });
    expect(classifyResendError(503, null)).toMatchObject({ retryable: true, kind: "server" });
    expect(classifyResendError(401, null)).toMatchObject({ retryable: false, kind: "auth" });
    expect(classifyResendError(422, { message: "The from domain is not verified" })).toMatchObject({ retryable: false, kind: "domain" });
    expect(classifyResendError(422, { message: "Invalid to address" })).toMatchObject({ retryable: false, kind: "invalid_recipient" });
  });
});

describe("outbound email delivery rules", () => {
  const ctx = (over: Partial<EmailDeliveryContext> = {}): EmailDeliveryContext => ({
    id: "m1", practiceId: "p1", status: "queued", emailMessageId: null, body: "Thanks, see you soon.", subject: "Appointment", recipient: "pat@example.com",
    serviceEmailWithdrawn: false, inReplyTo: "<in@x>",
    account: { fromName: "Elm Street Dental", fromEmail: "reception@elm.example", replyTo: null, domainStatus: "verified", status: "connected" }, ...over,
  });
  const harness = (c: EmailDeliveryContext | null, provider?: Partial<EmailProvider>) => {
    const store: EmailDeliveryStore = { getContext: vi.fn(async () => c), markSent: vi.fn(async () => {}), markFailed: vi.fn(async () => {}) };
    const send = vi.fn(async () => ({ messageId: "em_1" }));
    return { store, send, provider: { mode: "live", send, domainStatus: async () => "verified", ...provider } as EmailProvider };
  };

  it("sends with the practice identity, a Re: subject and threading, then records the id", async () => {
    const h = harness(ctx());
    expect(await deliverOutboundEmail("m1", h)).toEqual({ outcome: "sent", emailMessageId: "em_1" });
    expect(h.send).toHaveBeenCalledWith({ from: "Elm Street Dental <reception@elm.example>", to: "pat@example.com", replyTo: null, subject: "Re: Appointment", text: "Thanks, see you soon.", inReplyTo: "<in@x>" });
    expect(h.store.markSent).toHaveBeenCalledWith("m1", "em_1");
  });
  it("never sends twice and never sends a missing message", async () => {
    for (const c of [ctx({ status: "sent" }), ctx({ emailMessageId: "em_x" }), ctx({ status: "bounced" })]) {
      const h = harness(c);
      expect((await deliverOutboundEmail("m1", h)).outcome).toBe("already_sent");
      expect(h.send).not.toHaveBeenCalled();
    }
    expect((await deliverOutboundEmail("m1", harness(ctx({ status: "failed" })))).outcome).toBe("already_failed");
    expect((await deliverOutboundEmail("m1", harness(null))).outcome).toBe("missing");
  });
  it.each([
    ["the patient withdrew service email", { serviceEmailWithdrawn: true }, /asked not to be emailed/],
    ["no account", { account: null }, /not set up/],
    ["a disconnected account", { account: { fromName: "x", fromEmail: "a@b.co", replyTo: null, domainStatus: "verified", status: "disconnected" } }, /not set up/],
    ["an unverified domain", { account: { fromName: "x", fromEmail: "a@b.co", replyTo: null, domainStatus: "pending", status: "pending" } }, /not been verified/],
    ["no valid recipient", { recipient: null }, /No valid email address/],
  ])("fails permanently without sending when %s", async (_label, over, reason) => {
    const h = harness(ctx(over as Partial<EmailDeliveryContext>));
    const r = await deliverOutboundEmail("m1", h);
    expect(r).toMatchObject({ outcome: "failed", reason: expect.stringMatching(reason as RegExp) });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.store.markFailed).toHaveBeenCalled();
  });
  it("retries retryable provider errors until the last attempt, then fails; permanent errors fail at once", async () => {
    const retry = harness(ctx(), { send: vi.fn(async () => { throw new EmailSendError("slow down", true, "rate_limit"); }) });
    await expect(deliverOutboundEmail("m1", retry, { isLastAttempt: false })).rejects.toThrow(/slow down/);
    expect(retry.store.markFailed).not.toHaveBeenCalled();
    expect(await deliverOutboundEmail("m1", retry, { isLastAttempt: true })).toMatchObject({ outcome: "failed", reason: expect.stringMatching(/gave up/) });
    const perm = harness(ctx(), { send: vi.fn(async () => { throw new EmailSendError("bad domain", false, "domain"); }) });
    expect(await deliverOutboundEmail("m1", perm, { isLastAttempt: false })).toMatchObject({ outcome: "failed", reason: "bad domain" });
  });
  it("strips header-breaking characters from the display name", async () => {
    const h = harness(ctx({ account: { fromName: 'Elm "Street"\r\nBcc: x@y.z <Dental>', fromEmail: "r@elm.example", replyTo: null, domainStatus: "verified", status: "connected" } }));
    await deliverOutboundEmail("m1", h);
    const from = (h.send.mock.calls[0] as unknown as [{ from: string }])[0].from;
    expect(from).not.toMatch(/[\r\n"]/);
    expect(from).toMatch(/<r@elm\.example>$/);
  });
  it("builds reply subjects", () => {
    expect(replySubject("Appointment")).toBe("Re: Appointment");
    expect(replySubject("RE: Appointment")).toBe("RE: Appointment");
    expect(replySubject(null)).toBe("Re: Your enquiry");
  });
});

describe("templates", () => {
  it("fills known placeholders and reports the ones it could not fill", () => {
    expect(renderTemplate("Hi {{first_name}}, welcome to {{ practice_name }}", { first_name: "Alice", practice_name: "Elm Street Dental" })).toEqual({ text: "Hi Alice, welcome to Elm Street Dental", unresolved: [] });
    expect(renderTemplate("Hi {{first_name}} {{unknown}}", { first_name: "  " })).toEqual({ text: "Hi {{first_name}} {{unknown}}", unresolved: ["first_name", "unknown"] });
  });
  it("finds unknown placeholders", () => {
    expect(unknownPlaceholders("{{first_name}} {{appointment_date}} {{APPOINTMENT_DATE}}")).toEqual(["appointment_date"]);
  });
  it("validation rejects unknown placeholders, bad names and empty bodies", () => {
    const ok = { name: "Welcome", body: "Hi {{first_name}}" };
    expect(templateCreateSchema.safeParse(ok).success).toBe(true);
    expect(templateCreateSchema.safeParse({ ...ok, body: "Hi {{surname}}" }).success).toBe(false);
    expect(templateCreateSchema.safeParse({ ...ok, whatsappTemplateName: "Bad Name" }).success).toBe(false);
    expect(templateCreateSchema.safeParse({ ...ok, body: "  " }).success).toBe(false);
    expect(templateUpdateSchema.safeParse({}).success).toBe(false);
    expect(templateCreateSchema.parse({ ...ok, practiceId: "x", practice_id: "x" })).not.toHaveProperty("practice_id");
  });
});

describe("request validation", () => {
  it("email account: valid addresses only, display name cannot inject headers", () => {
    expect(emailAccountSchema.parse({ fromName: "Elm Street Dental", fromEmail: " Reception@Elm.Example ", replyTo: "" })).toMatchObject({ fromEmail: "reception@elm.example", replyTo: null });
    expect(emailAccountSchema.safeParse({ fromName: "Elm\r\nBcc: x", fromEmail: "a@b.co" }).success).toBe(false);
    expect(emailAccountSchema.safeParse({ fromName: "Elm", fromEmail: "nope" }).success).toBe(false);
    expect(emailAccountSchema.parse({ fromName: "Elm", fromEmail: "a@b.co", status: "connected", domainStatus: "verified" })).not.toHaveProperty("domainStatus");
  });
  it("reply: body required and limited; ids must be uuids", () => {
    expect(replyV2Schema.safeParse({ body: "Hello" }).success).toBe(true);
    expect(replyV2Schema.safeParse({ body: "  " }).success).toBe(false);
    expect(replyV2Schema.safeParse({ body: "x".repeat(4097) }).success).toBe(false);
    expect(replyV2Schema.safeParse({ body: "Hi", templateId: "nope" }).success).toBe(false);
  });
});
