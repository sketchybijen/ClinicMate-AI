/**
 * Unified inbox: the shapes the API returns and the screens consume (camelCase, ISO dates).
 * Responses use the standard envelope { data } / { error }.
 *
 * Data layer: src/lib/database/inbox.ts (server pages and routes share it).
 */
export type Channel = "whatsapp" | "email";
export type ConversationStatus = "open" | "closed";
export type MessageStatus = "received" | "queued" | "sent" | "delivered" | "read" | "failed" | "bounced" | "complained";

export interface ConversationListItem {
  id: string; channel: Channel; status: ConversationStatus; subject: string | null;
  patientId: string; patientName: string;
  lastMessageAt: string | null; lastMessagePreview: string | null; unreadCount: number;
  aiPaused: boolean; aiPausedReason: string | null;
  assignedTo: string | null; assignedToName: string | null;
  /** An open handover is waiting for staff */
  hasOpenHandoff: boolean; handoffReason: string | null;
  hasPendingSuggestion: boolean;
}

export interface MessageDto {
  id: string; direction: "inbound" | "outbound"; senderType: "customer" | "ai" | "staff" | "system";
  senderName: string | null; body: string; status: MessageStatus; error: string | null; createdAt: string;
  /** Mock sends (no real WhatsApp/email left this machine) */
  simulated: boolean;
}
export interface NoteDto { id: string; body: string; createdBy: string | null; createdByName: string | null; createdAt: string }
export interface SuggestionDto { id: string; body: string; createdAt: string; intent: string | null }

export interface ConversationDetail extends ConversationListItem {
  /** WhatsApp: false once the 24-hour reply window has closed (free text is then refused). */
  canReplyFreeText: boolean;
  /** Why replying is not possible right now, if so */
  replyBlockedReason: string | null;
  patient: { id: string; displayName: string; optedOut: boolean; email: string | null; phone: string | null };
  messages: MessageDto[];
  notes: NoteDto[];
  suggestion: SuggestionDto | null;
}

export interface TemplateDto {
  id: string; name: string; channel: "any" | Channel; category: "administrative" | "marketing"; subject: string | null; body: string;
  whatsappTemplateName: string | null; whatsappStatus: "not_submitted" | "pending" | "approved" | "rejected"; isActive: boolean; updatedAt: string;
}

export interface EmailAccountDto {
  id: string; fromName: string; fromEmail: string; replyTo: string | null;
  domainStatus: "unverified" | "pending" | "verified" | "failed"; status: "pending" | "connected" | "error" | "disconnected";
  lastError: string | null;
  /** The address mail should be sent to for it to reach this practice, e.g. <token>@<EMAIL_INBOUND_DOMAIN> */
  inboundAddress: string | null;
  mode: "live" | "mock";
}
