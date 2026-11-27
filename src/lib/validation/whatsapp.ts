import { z } from "zod";

export const connectWhatsAppSchema = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,25}$/, "Phone number ID is digits only (from Meta's API Setup page)"),
  wabaId: z.string().trim().regex(/^\d{5,25}$/, "WhatsApp Business Account ID is digits only").optional(),
  accessToken: z.string().trim().min(20, "Access token looks too short").max(1000),
});

export const replySchema = z.object({
  // WhatsApp text messages are limited to 4096 characters.
  body: z.string().trim().min(1, "Message cannot be empty").max(4096, "Message is too long (4096 character limit)"),
});

export const uuidSchema = z.uuid();

/** What the browser sends after Meta's Embedded Signup pop-up completes. */
export const embeddedSignupSchema = z.object({
  code: z.string().trim().min(10, "Missing authorisation code").max(2000),
  phoneNumberId: z.string().trim().regex(/^\d{5,25}$/, "Invalid phone number ID"),
  wabaId: z.string().trim().regex(/^\d{5,25}$/, "Invalid WhatsApp Business Account ID"),
});
