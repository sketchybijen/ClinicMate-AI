import { z } from "zod";
import { unknownPlaceholders } from "@/lib/inbox/templates";

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

export const inboxQuery = z.object({
  channel: z.enum(["whatsapp", "email"]).optional(),
  status: z.enum(["open", "closed"]).default("open"),
  assigned: z.union([z.literal("me"), z.literal("unassigned"), z.uuid()]).optional(),
  needsAttention: z.enum(["true", "false"]).optional(),       // open handover or unread
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export const messagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  before: z.iso.datetime({ offset: true }).optional(),
});

export const assignSchema = z.object({ userId: z.uuid().nullable() });
export const noteSchema = z.object({ body: z.string().trim().min(1, "Write a note").max(2000) });
export const conversationStatusSchema = z.object({ status: z.enum(["open", "closed"]) });
export const suggestionResolveSchema = z.object({ status: z.enum(["used", "dismissed"]) });

/** The reply composer. templateId is only used to enforce template rules (e.g. no marketing yet). */
export const replyV2Schema = z.object({
  body: z.string().trim().min(1, "Message cannot be empty").max(4096, "Message is too long (4096 character limit)"),
  templateId: z.uuid().optional(),
  suggestionId: z.uuid().optional(),
});

// Fields WITHOUT defaults: an update must never fill in values the caller did not send.
const templateFields = z.object({
  name: z.string().trim().min(1, "Give the template a name").max(80),
  channel: z.enum(["any", "whatsapp", "email"]),
  category: z.enum(["administrative", "marketing"]),
  subject: z.preprocess(blankToNull, z.string().trim().max(200).nullable()).optional(),
  body: z.string().trim().min(1, "Write the message").max(4000),
  whatsappTemplateName: z.preprocess(blankToNull, z.string().trim().regex(/^[a-z0-9_]+$/, "Lower-case letters, numbers and underscores only").max(512).nullable()).optional(),
  isActive: z.boolean(),
});
const templateBase = templateFields.extend({
  channel: templateFields.shape.channel.default("any"),
  category: templateFields.shape.category.default("administrative"),
  isActive: templateFields.shape.isActive.default(true),
});
const noUnknownPlaceholders = (v: { body?: string; subject?: string | null }, ctx: z.RefinementCtx) => {
  const unknown = unknownPlaceholders(`${v.body ?? ""} ${v.subject ?? ""}`);
  if (unknown.length) ctx.addIssue({ code: "custom", path: ["body"], message: `Unknown placeholder: ${unknown.map((u) => `{{${u}}}`).join(", ")}. Use {{first_name}}, {{full_name}} or {{practice_name}}.` });
};
export const templateCreateSchema = templateBase.superRefine(noUnknownPlaceholders);
export const templateUpdateSchema = templateFields.partial().superRefine(noUnknownPlaceholders)
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

const emailAddress = z.string().trim().toLowerCase().max(200).pipe(z.email("Enter a valid email address"));
export const emailAccountSchema = z.object({
  fromName: z.string().trim().min(1, "Enter the name patients will see").max(100).regex(/^[^<>"\r\n]+$/, "Remove < > and quote characters"),
  fromEmail: emailAddress,
  replyTo: z.preprocess(blankToNull, emailAddress.nullable()).optional(),
});
