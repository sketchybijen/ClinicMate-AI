import { z } from "zod";

/**
 * Turns a Meta webhook payload into plain events. Parsing is deliberately forgiving:
 * Meta adds fields over time and sends many event kinds we do not handle, so anything
 * unrecognised is skipped rather than rejected (a 4xx would make Meta retry forever).
 */
export interface InboundMessageEvent {
  kind: "message";
  phoneNumberId: string;
  waId: string;              // customer's number, digits only
  profileName: string | null;
  messageId: string;         // wamid, also our dedupe key
  type: string;              // text, image, audio, button, interactive, ...
  body: string | null;       // text content when the message has any
  timestamp: Date;
}

export interface StatusEvent {
  kind: "status";
  phoneNumberId: string;
  messageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  recipientId: string | null;
  errorMessage: string | null;
  timestamp: Date;
}

export type WebhookEvent = InboundMessageEvent | StatusEvent;

const messageSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  timestamp: z.string().optional(),
  type: z.string().default("unknown"),
  text: z.object({ body: z.string() }).optional(),
  button: z.object({ text: z.string().optional() }).optional(),
  interactive: z
    .object({
      button_reply: z.object({ title: z.string().optional() }).optional(),
      list_reply: z.object({ title: z.string().optional() }).optional(),
    })
    .optional(),
});

const statusSchema = z.object({
  id: z.string().min(1),
  status: z.string(),
  timestamp: z.string().optional(),
  recipient_id: z.string().optional(),
  errors: z.array(z.object({ code: z.number().optional(), title: z.string().optional(), message: z.string().optional() })).optional(),
});

const valueSchema = z.object({
  metadata: z.object({ phone_number_id: z.string().min(1) }),
  contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string().optional() }).optional() })).optional(),
  messages: z.array(z.unknown()).optional(),
  statuses: z.array(z.unknown()).optional(),
});

const payloadSchema = z.object({
  object: z.string(),
  entry: z.array(z.object({ changes: z.array(z.object({ field: z.string().optional(), value: z.unknown() })).default([]) })).default([]),
});

const toDate = (ts?: string) => {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
};

const STATUSES = new Set(["sent", "delivered", "read", "failed"]);

export function parseWebhookPayload(payload: unknown): WebhookEvent[] {
  const top = payloadSchema.safeParse(payload);
  if (!top.success || top.data.object !== "whatsapp_business_account") return [];

  const events: WebhookEvent[] = [];
  for (const entry of top.data.entry) {
    for (const change of entry.changes) {
      const value = valueSchema.safeParse(change.value);
      if (!value.success) continue;
      const { metadata, contacts = [], messages = [], statuses = [] } = value.data;
      const names = new Map(contacts.map((c) => [c.wa_id, c.profile?.name ?? null]));

      for (const raw of messages) {
        const m = messageSchema.safeParse(raw);
        if (!m.success) continue;
        const msg = m.data;
        events.push({
          kind: "message",
          phoneNumberId: metadata.phone_number_id,
          waId: msg.from.replace(/\D/g, ""),
          profileName: names.get(msg.from) ?? null,
          messageId: msg.id,
          type: msg.type,
          body: msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? null,
          timestamp: toDate(msg.timestamp),
        });
      }

      for (const raw of statuses) {
        const s = statusSchema.safeParse(raw);
        if (!s.success || !STATUSES.has(s.data.status)) continue;
        const err = s.data.errors?.[0];
        events.push({
          kind: "status",
          phoneNumberId: metadata.phone_number_id,
          messageId: s.data.id,
          status: s.data.status as StatusEvent["status"],
          recipientId: s.data.recipient_id ?? null,
          errorMessage: err ? [err.code, err.title ?? err.message].filter(Boolean).join(": ") : null,
          timestamp: toDate(s.data.timestamp),
        });
      }
    }
  }
  return events;
}
