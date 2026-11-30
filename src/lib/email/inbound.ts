import { createHmac, timingSafeEqual } from "node:crypto";
import { normaliseEmail } from "@/lib/patients/normalise";

/**
 * Inbound email webhook: signature verification and payload parsing. Pure functions.
 *
 * Signature: Svix-style headers (svix-id, svix-timestamp, svix-signature), which Resend uses for its
 * webhooks: signed content is `${id}.${timestamp}.${rawBody}`, HMAC-SHA256 with the base64 secret
 * (after the "whsec_" prefix), compared in constant time against each "v1,<base64>" entry, within a
 * 5-minute tolerance to stop replays.
 *
 * NOT VERIFIED against real Resend: the payload shapes below follow Resend's documented event
 * names; real inbound payloads should be checked on a development account before pilot.
 */
const TOLERANCE_SECONDS = 5 * 60;

export function verifySvixSignature(rawBody: string, headers: { id: string | null; timestamp: string | null; signature: string | null }, secret: string, nowMs = Date.now()): boolean {
  if (!headers.id || !headers.timestamp || !headers.signature || !secret) return false;
  const ts = Number(headers.timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  const expected = createHmac("sha256", key).update(`${headers.id}.${headers.timestamp}.${rawBody}`, "utf8").digest();
  return headers.signature.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** For tests and local simulation. */
export function signSvix(rawBody: string, id: string, timestamp: string, secret: string): string {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  return "v1," + createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`, "utf8").digest("base64");
}

export interface InboundEmail {
  fromEmail: string; fromName: string | null; to: string[]; subject: string; messageId: string; text: string; sentAt: string | null;
}
export type EmailEvent =
  | { type: "received"; eventId: string; email: InboundEmail }
  | { type: "status"; eventId: string; status: "delivered" | "bounced" | "complained" | "failed"; emailId: string; recipient: string | null; error: string | null }
  | { type: "ignored" };

const MAX_BODY = 20_000;

/** "Name <a@b.co>" or "a@b.co" -> { email, name } */
export function parseAddress(raw: string | null | undefined): { email: string | null; name: string | null } {
  const s = (raw ?? "").trim();
  const m = s.match(/^(.*?)<([^>]+)>$/);
  const email = normaliseEmail(m ? m[2] : s);
  const name = m ? m[1].replace(/^["'\s]+|["'\s]+$/g, "") : "";
  return { email, name: name || null };
}

/** Plain text from an email: HTML removed, quoted replies and signatures-by-convention cut, length capped. */
export function toPlainText(text: string | null | undefined, html: string | null | undefined): string {
  let body = (text ?? "").trim();
  if (!body && html) {
    body = html
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  }
  // Cut the quoted previous message ("On Tue, ... wrote:" and "> quoted" blocks).
  const cut = body.search(/\n\s*(On .{5,200}wrote:|-{2,}\s*Original Message\s*-{2,}|From:\s.+\nSent:\s)/i);
  if (cut > 0) body = body.slice(0, cut);
  body = body.split("\n").filter((l) => !l.trim().startsWith(">")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return body.slice(0, MAX_BODY);
}

/** The inbound routing token from an address like "<token>@inbound.example.com" (also "<token>+tag@..."). */
export function inboundToken(address: string): string | null {
  const local = address.split("@")[0]?.toLowerCase().split("+")[0] ?? "";
  return /^[0-9a-f]{32}$/.test(local) ? local : null;
}

/** Map a webhook body to something the application understands. Unknown events are ignored, never errors. */
export function parseEmailEvent(body: unknown, svixId: string): EmailEvent {
  const b = body as { type?: string; data?: Record<string, unknown> } | null;
  const d = b?.data;
  if (!b?.type || !d || typeof d !== "object") return { type: "ignored" };

  if (b.type === "email.received") {
    const from = parseAddress(String(d.from ?? ""));
    const to = (Array.isArray(d.to) ? d.to : [d.to]).map((t) => parseAddress(String(t ?? "")).email).filter((v): v is string => Boolean(v));
    const messageId = String(d.message_id ?? d.email_id ?? "").trim();
    if (!from.email || !messageId || to.length === 0) return { type: "ignored" };
    return {
      type: "received", eventId: `recv:${svixId}`,
      email: {
        fromEmail: from.email, fromName: from.name, to, subject: String(d.subject ?? "").slice(0, 300), messageId,
        text: toPlainText(typeof d.text === "string" ? d.text : null, typeof d.html === "string" ? d.html : null),
        sentAt: typeof d.created_at === "string" ? d.created_at : null,
      },
    };
  }

  const status = ({ "email.delivered": "delivered", "email.bounced": "bounced", "email.complained": "complained", "email.failed": "failed" } as const)[b.type as "email.delivered"];
  if (status && typeof d.email_id === "string") {
    const to = Array.isArray(d.to) ? parseAddress(String(d.to[0] ?? "")).email : null;
    const err = (d.bounce as { message?: string } | undefined)?.message ?? (typeof d.reason === "string" ? d.reason : null);
    return { type: "status", eventId: `status:${svixId}`, status, emailId: d.email_id, recipient: to, error: err };
  }
  return { type: "ignored" };
}
