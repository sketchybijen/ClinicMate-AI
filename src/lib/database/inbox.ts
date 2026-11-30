import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ConversationDetail, ConversationListItem, EmailAccountDto, MessageDto, NoteDto, SuggestionDto, TemplateDto } from "@/lib/inbox/dto";
import { displayName } from "@/lib/patients/normalise";
import { isWithinServiceWindow } from "@/lib/whatsapp/window";
import { isMockMessageId } from "@/lib/whatsapp/client";
import { emailMode, isMockEmailId } from "@/lib/email/client";

/**
 * Reads for the unified inbox, shared by the API routes and the server-rendered screens. Every
 * function takes the signed-in user's client (RLS decides what comes back) and filters by practice.
 */
type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));
function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

const LIST_COLUMNS = "id, channel, status, subject, patient_id, last_message_at, last_message_preview, unread_count, ai_paused, ai_paused_reason, assigned_to, patients(first_name, last_name, name, wa_id)";

async function userNames(db: SupabaseClient, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((v): v is string => Boolean(v)))];
  if (!unique.length) return new Map();
  const rows = (must(await db.from("users").select("id, full_name, email").in("id", unique)) as Row[] | null) ?? [];
  return new Map(rows.map((u) => [u.id as string, (str(u.full_name) ?? str(u.email) ?? "Someone") as string]));
}

function toListItem(r: Row, extra: { names: Map<string, string>; handoffs: Map<string, string>; suggestions: Set<string> }): ConversationListItem {
  const p = r.patients as { first_name: string | null; last_name: string | null; name: string | null; wa_id: string | null } | null;
  const id = r.id as string;
  return {
    id, channel: r.channel as ConversationListItem["channel"], status: r.status as ConversationListItem["status"], subject: str(r.subject),
    patientId: r.patient_id as string,
    patientName: displayName({ firstName: p?.first_name, lastName: p?.last_name, name: p?.name, waId: p?.wa_id }),
    lastMessageAt: str(r.last_message_at), lastMessagePreview: str(r.last_message_preview), unreadCount: Number(r.unread_count ?? 0),
    aiPaused: Boolean(r.ai_paused), aiPausedReason: str(r.ai_paused_reason),
    assignedTo: str(r.assigned_to), assignedToName: r.assigned_to ? extra.names.get(r.assigned_to as string) ?? null : null,
    hasOpenHandoff: extra.handoffs.has(id), handoffReason: extra.handoffs.get(id) ?? null, hasPendingSuggestion: extra.suggestions.has(id),
  };
}

async function listExtras(db: SupabaseClient, practiceId: string, conversationIds: string[], assignees: (string | null)[]) {
  const [handoffs, suggestions, names] = await Promise.all([
    conversationIds.length ? db.from("handoffs").select("conversation_id, reason").eq("practice_id", practiceId).eq("status", "open").in("conversation_id", conversationIds) : Promise.resolve({ data: [], error: null }),
    conversationIds.length ? db.from("message_suggestions").select("conversation_id").eq("practice_id", practiceId).eq("status", "pending").in("conversation_id", conversationIds) : Promise.resolve({ data: [], error: null }),
    userNames(db, assignees),
  ]);
  return {
    names,
    handoffs: new Map(((must(handoffs) as Row[] | null) ?? []).map((h) => [h.conversation_id as string, h.reason as string])),
    suggestions: new Set(((must(suggestions) as Row[] | null) ?? []).map((s) => s.conversation_id as string)),
  };
}

export async function listConversations(
  db: SupabaseClient, practiceId: string, userId: string,
  opts: { channel?: string; status: string; assigned?: string; needsAttention?: string; limit: number; offset: number },
): Promise<ConversationListItem[]> {
  let q = db.from("conversations").select(LIST_COLUMNS).eq("practice_id", practiceId).eq("status", opts.status);
  if (opts.channel) q = q.eq("channel", opts.channel);
  if (opts.assigned === "me") q = q.eq("assigned_to", userId);
  else if (opts.assigned === "unassigned") q = q.is("assigned_to", null);
  else if (opts.assigned) q = q.eq("assigned_to", opts.assigned);
  if (opts.needsAttention === "true") q = q.or("unread_count.gt.0,ai_paused.eq.true");
  const rows = (must(await q.order("last_message_at", { ascending: false, nullsFirst: false }).range(opts.offset, opts.offset + opts.limit - 1)) as Row[] | null) ?? [];
  const extra = await listExtras(db, practiceId, rows.map((r) => r.id as string), rows.map((r) => r.assigned_to as string | null));
  return rows.map((r) => toListItem(r, extra));
}

export async function getConversationDetail(
  db: SupabaseClient, practiceId: string, conversationId: string, opts: { limit: number; before?: string } = { limit: 100 },
): Promise<ConversationDetail | null> {
  const conv = must(await db.from("conversations").select(`${LIST_COLUMNS}, last_inbound_at`).eq("practice_id", practiceId).eq("id", conversationId).maybeSingle()) as Row | null;
  if (!conv) return null;
  const patientId = conv.patient_id as string;

  let mq = db.from("messages").select("id, direction, sender_type, sent_by, body, status, error, created_at, wa_message_id, email_message_id").eq("practice_id", practiceId).eq("conversation_id", conversationId);
  if (opts.before) mq = mq.lt("created_at", opts.before);
  const [messages, notes, suggestion, patient, contacts, account] = await Promise.all([
    mq.order("created_at", { ascending: false }).limit(opts.limit),
    db.from("conversation_notes").select("id, body, created_by, created_at").eq("practice_id", practiceId).eq("conversation_id", conversationId).order("created_at"),
    db.from("message_suggestions").select("id, body, meta, created_at").eq("practice_id", practiceId).eq("conversation_id", conversationId).eq("status", "pending").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("patients").select("opted_out, first_name, last_name, name, wa_id").eq("id", patientId).maybeSingle(),
    db.from("patient_contacts").select("kind, value, invalid_at, is_primary").eq("patient_id", patientId).order("is_primary", { ascending: false }),
    db.from("email_accounts").select("domain_status, status").eq("practice_id", practiceId).maybeSingle(),
  ]);
  const msgRows = ((must(messages) as Row[] | null) ?? []).reverse();
  const noteRows = (must(notes) as Row[] | null) ?? [];
  const extra = await listExtras(db, practiceId, [conversationId], [conv.assigned_to as string | null]);
  const names = await userNames(db, [...msgRows.map((m) => m.sent_by as string | null), ...noteRows.map((n) => n.created_by as string | null)]);
  const p = (must(patient) as Row | null) ?? {};
  const contactRows = (must(contacts) as Row[] | null) ?? [];
  const email = contactRows.find((c) => c.kind === "email" && !c.invalid_at);
  const phone = contactRows.find((c) => c.kind !== "email");
  const acct = must(account) as { domain_status: string; status: string } | null;

  const channel = conv.channel as "whatsapp" | "email";
  let blocked: string | null = null;
  if (p.opted_out) blocked = "This patient has asked not to be messaged.";
  else if (channel === "whatsapp" && !isWithinServiceWindow(str(conv.last_inbound_at))) blocked = "WhatsApp only allows free-form replies within 24 hours of the patient's last message.";
  else if (channel === "email" && (!acct || acct.status === "disconnected")) blocked = "Email is not set up for this practice (Settings > Email).";
  else if (channel === "email" && acct && acct.domain_status !== "verified") blocked = "The sending address has not been verified yet (Settings > Email).";
  else if (channel === "email" && !email) blocked = "There is no valid email address on file for this patient.";

  const toMessage = (m: Row): MessageDto => ({
    id: m.id as string, direction: m.direction as MessageDto["direction"], senderType: m.sender_type as MessageDto["senderType"],
    senderName: m.sent_by ? names.get(m.sent_by as string) ?? null : null, body: m.body as string, status: m.status as MessageDto["status"],
    error: str(m.error), createdAt: m.created_at as string,
    simulated: isMockMessageId(str(m.wa_message_id)) || isMockEmailId(str(m.email_message_id)),
  });
  const s = must(suggestion) as Row | null;
  const sug: SuggestionDto | null = s ? { id: s.id as string, body: s.body as string, createdAt: s.created_at as string, intent: str((s.meta as { intent?: string } | null)?.intent) } : null;

  return {
    ...toListItem(conv, extra),
    canReplyFreeText: blocked === null, replyBlockedReason: blocked,
    patient: { id: patientId, displayName: displayName({ firstName: str(p.first_name), lastName: str(p.last_name), name: str(p.name), waId: str(p.wa_id) }), optedOut: Boolean(p.opted_out), email: str(email?.value), phone: str(phone?.value) },
    messages: msgRows.map(toMessage),
    notes: noteRows.map((n): NoteDto => ({ id: n.id as string, body: n.body as string, createdBy: str(n.created_by), createdByName: n.created_by ? names.get(n.created_by as string) ?? null : null, createdAt: n.created_at as string })),
    suggestion: sug,
  };
}

export async function listTemplates(db: SupabaseClient, practiceId: string, opts: { channel?: string; activeOnly?: boolean } = {}): Promise<TemplateDto[]> {
  let q = db.from("message_templates").select("id, name, channel, category, subject, body, whatsapp_template_name, whatsapp_status, is_active, updated_at").eq("practice_id", practiceId);
  if (opts.activeOnly) q = q.eq("is_active", true);
  if (opts.channel) q = q.in("channel", ["any", opts.channel]);
  return ((must(await q.order("name")) as Row[] | null) ?? []).map((t) => ({
    id: t.id as string, name: t.name as string, channel: t.channel as TemplateDto["channel"], category: t.category as TemplateDto["category"],
    subject: str(t.subject), body: t.body as string, whatsappTemplateName: str(t.whatsapp_template_name),
    whatsappStatus: t.whatsapp_status as TemplateDto["whatsappStatus"], isActive: Boolean(t.is_active), updatedAt: t.updated_at as string,
  }));
}

export async function getEmailAccount(db: SupabaseClient, practiceId: string): Promise<EmailAccountDto | null> {
  const a = must(await db.from("email_accounts").select("id, from_name, from_email, reply_to, domain_status, status, last_error, inbound_token").eq("practice_id", practiceId).maybeSingle()) as Row | null;
  if (!a) return null;
  const domain = process.env.EMAIL_INBOUND_DOMAIN;
  return {
    id: a.id as string, fromName: a.from_name as string, fromEmail: a.from_email as string, replyTo: str(a.reply_to),
    domainStatus: a.domain_status as EmailAccountDto["domainStatus"], status: a.status as EmailAccountDto["status"], lastError: str(a.last_error),
    inboundAddress: domain ? `${a.inbound_token}@${domain}` : null, mode: emailMode(),
  };
}
