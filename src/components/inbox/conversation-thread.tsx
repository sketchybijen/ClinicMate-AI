"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AlertCircle, Bot, Check, CheckCheck, Clock, Pause, Play, Sparkles, StickyNote } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import type { ConversationDetail, MessageDto, NoteDto, TemplateDto } from "@/lib/inbox/dto";
import type { TeamMemberDto } from "@/lib/patients/dto";
import { renderTemplate } from "@/lib/inbox/templates";
import { api, errorText, formatDateTime, inputClass, textareaClass } from "@/components/patients/api";
import { cn } from "@/lib/utils";
import { ChannelIcon, channelLabel, handoffText } from "./shared";

const REPLY_ERRORS: Record<string, string> = {
  opted_out: "This patient has opted out of messages, so nothing can be sent.",
  window_closed: "The 24-hour WhatsApp reply window has closed. Only an approved template can be sent now.",
  email_not_configured: "Email is not set up for this practice yet. Add a sender address in Settings, then Email.",
  email_not_verified: "The practice email domain has not been checked yet. Check it in Settings, then Email.",
  no_valid_email: "This patient has no valid email address on file.",
  marketing_blocked: "Marketing messages cannot be sent yet.",
};

type TimelineItem = { kind: "message"; at: string; message: MessageDto } | { kind: "note"; at: string; note: NoteDto };

function StatusIcon({ message }: { message: MessageDto }) {
  const s = message.status;
  if (s === "failed" || s === "bounced" || s === "complained") return <AlertCircle className="size-3.5 text-destructive" aria-label={s} role="img" />;
  if (s === "queued") return <Clock className="size-3.5" aria-label="Queued" role="img" />;
  if (s === "sent") return <Check className="size-3.5" aria-label="Sent" role="img" />;
  if (s === "delivered") return <CheckCheck className="size-3.5" aria-label="Delivered" role="img" />;
  if (s === "read") return <CheckCheck className="size-3.5 text-primary" aria-label="Read" role="img" />;
  return null;
}

const ERROR_LABEL: Record<string, string> = { failed: "Failed to send", bounced: "Email bounced", complained: "Marked as spam by the recipient" };

function MessageBubble({ m }: { m: MessageDto }) {
  const inbound = m.direction === "inbound";
  const sender = m.senderType === "customer" ? "Patient" : m.senderType === "ai" ? "Assistant" : m.senderType === "staff" ? m.senderName ?? "Practice team" : "System";
  const bad = m.status === "failed" || m.status === "bounced" || m.status === "complained";
  return (
    <li className={cn("flex", inbound ? "justify-start" : "justify-end")}>
      <div className={cn("max-w-[85%] space-y-1 rounded-2xl px-3.5 py-2 text-sm", inbound ? "bg-muted" : m.senderType === "ai" ? "bg-accent" : "bg-primary text-primary-foreground")}>
        <p className={cn("flex items-center gap-1 text-xs font-medium", inbound ? "text-muted-foreground" : m.senderType === "ai" ? "text-muted-foreground" : "text-primary-foreground/80")}>
          {m.senderType === "ai" && <Bot className="size-3" />}{sender}
        </p>
        <p className="whitespace-pre-wrap break-words">{m.body}</p>
        <div className={cn("flex flex-wrap items-center justify-end gap-2 text-xs", inbound || m.senderType === "ai" ? "text-muted-foreground" : "text-primary-foreground/80")}>
          {m.simulated && <span className="rounded border px-1 text-[10px] uppercase tracking-wide">Simulated</span>}
          <time dateTime={m.createdAt}>{formatDateTime(m.createdAt)}</time>
          {!inbound && <StatusIcon message={m} />}
        </div>
        {bad && <p role="alert" className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive">{ERROR_LABEL[m.status]}{m.error ? `: ${m.error}` : ""}</p>}
      </div>
    </li>
  );
}

function NoteBubble({ n }: { n: NoteDto }) {
  return (
    <li className="flex justify-center">
      <div className="w-full max-w-[90%] space-y-1 rounded-lg border border-yellow-300 bg-yellow-50 px-3.5 py-2 text-sm text-yellow-950 dark:border-yellow-700/60 dark:bg-yellow-950/30 dark:text-yellow-100">
        <p className="flex items-center gap-1 text-xs font-medium"><StickyNote className="size-3" /> Internal note, not sent · {n.createdByName ?? "Practice team"}</p>
        <p className="whitespace-pre-wrap break-words">{n.body}</p>
        <time dateTime={n.createdAt} className="block text-right text-xs opacity-70">{formatDateTime(n.createdAt)}</time>
      </div>
    </li>
  );
}

export function ConversationThread({ conversation: c, team, templates, practiceName, canReply, canManage }: {
  conversation: ConversationDetail; team: TeamMemberDto[]; templates: TemplateDto[]; practiceName: string; canReply: boolean; canManage: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"reply" | "note">("reply");
  const [text, setText] = useState("");
  const [suggestionId, setSuggestionId] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // Mark as read when opened (fire and forget).
  useEffect(() => {
    if (canManage && c.unreadCount > 0) {
      void fetch(`/api/conversations/${c.id}/read`, { method: "POST" }).then(() => router.refresh()).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id]);

  const timeline = useMemo<TimelineItem[]>(() => {
    const items: TimelineItem[] = [
      ...c.messages.map((message): TimelineItem => ({ kind: "message", at: message.createdAt, message })),
      ...c.notes.map((note): TimelineItem => ({ kind: "note", at: note.createdAt, note })),
    ];
    return items.sort((a, b) => a.at.localeCompare(b.at));
  }, [c.messages, c.notes]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [timeline.length]);

  async function act(method: string, url: string, body: unknown, ok: string) {
    setBusy(true);
    const res = await api(method, url, body);
    setBusy(false);
    if (!res.ok) { toast.error(errorText(res)); return false; }
    toast.success(ok);
    router.refresh();
    return true;
  }

  async function send() {
    const body = text.trim();
    if (!body) return;
    if (mode === "note") {
      if (await act("POST", `/api/conversations/${c.id}/notes`, { body }, "Note added")) setText("");
      return;
    }
    setBusy(true);
    const res = await api("POST", `/api/conversations/${c.id}/reply`, { body, ...(templateId ? { templateId } : {}), ...(suggestionId ? { suggestionId } : {}) });
    setBusy(false);
    if (!res.ok) { toast.error(REPLY_ERRORS[res.code] ?? errorText(res)); return; }
    toast.success(c.channel === "email" ? "Email sent" : "Message sent");
    setText(""); setSuggestionId(null); setTemplateId(null);
    router.refresh();
  }

  function insertTemplate(id: string) {
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    const first = c.patient.displayName.trim().split(/\s+/)[0];
    const { text: rendered, unresolved } = renderTemplate(t.body, { first_name: first, full_name: c.patient.displayName, practice_name: practiceName });
    setText(rendered); setTemplateId(t.id); setSuggestionId(null);
    if (unresolved.length) toast.warning(`Fill in before sending: ${unresolved.map((u) => `{{${u}}}`).join(", ")}`);
  }

  const blocked = c.replyBlockedReason;
  const composerDisabled = busy || (mode === "reply" && Boolean(blocked));

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="space-y-3 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold">
                <Link href={`/dashboard/patients/${c.patient.id}`} className="underline-offset-4 hover:underline">{c.patient.displayName}</Link>
              </h2>
              <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
                <ChannelIcon channel={c.channel} /> {channelLabel(c.channel)}
                {c.subject && <span>· {c.subject}</span>}
                {c.hasOpenHandoff && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Handover: {handoffText(c.handoffReason)}</Badge>}
                {c.aiPaused && <Badge variant="secondary">AI paused</Badge>}
              </p>
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="assignee" className="sr-only">Assigned to</label>
                <select id="assignee" className={cn(inputClass, "w-44")} disabled={busy} value={c.assignedTo ?? ""}
                  onChange={(e) => act("POST", `/api/conversations/${c.id}/assign`, { userId: e.target.value || null }, "Assignment updated")}>
                  <option value="">Unassigned</option>
                  {team.map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email}</option>)}
                </select>
                {c.channel === "whatsapp" && (c.aiPaused
                  ? <Button size="sm" variant="outline" disabled={busy} onClick={() => act("POST", `/api/conversations/${c.id}/resume`, undefined, "AI resumed")}><Play /> Resume AI</Button>
                  : <Button size="sm" variant="outline" disabled={busy} onClick={() => act("POST", `/api/conversations/${c.id}/pause`, undefined, "AI paused")}><Pause /> Pause AI</Button>)}
                <Button size="sm" variant="outline" disabled={busy} onClick={() => act("POST", `/api/conversations/${c.id}/status`, { status: c.status === "open" ? "closed" : "open" }, c.status === "open" ? "Conversation closed" : "Conversation reopened")}>
                  {c.status === "open" ? "Close" : "Reopen"}
                </Button>
              </div>
            )}
            {!canManage && <p className="text-sm text-muted-foreground">{c.assignedToName ? `Assigned to ${c.assignedToName}` : "Unassigned"} · {c.status === "open" ? "Open" : "Closed"}</p>}
          </div>
          {c.patient.optedOut && (
            <div role="status" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
              This patient has opted out of messages. The practice team cannot send them anything.
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="max-h-[50vh] min-h-48 overflow-y-auto pt-4">
          {timeline.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No messages yet.</p> : (
            <ul className="space-y-3" aria-label="Messages">
              {timeline.map((i) => i.kind === "message" ? <MessageBubble key={`m${i.message.id}`} m={i.message} /> : <NoteBubble key={`n${i.note.id}`} n={i.note} />)}
            </ul>
          )}
          <div ref={endRef} />
        </CardContent>
      </Card>

      {canReply && c.suggestion && (
        <Card className="border-primary/30">
          <CardContent className="space-y-2 pt-4">
            <p className="flex items-center gap-1.5 text-sm font-medium"><Sparkles className="size-4" /> Suggested reply</p>
            <p className="whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">{c.suggestion.body}</p>
            <p className="text-xs text-muted-foreground">Drafted by the assistant. Check it before sending.</p>
            <div className="flex gap-2">
              <Button size="sm" disabled={busy || mode !== "reply"} onClick={() => { setText(c.suggestion!.body); setSuggestionId(c.suggestion!.id); setTemplateId(null); }}>Use this</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act("POST", `/api/suggestions/${c.suggestion!.id}/resolve`, { status: "dismissed" }, "Suggestion dismissed")}>Dismiss</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {canReply && (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <div role="tablist" aria-label="Composer mode" className="flex gap-1">
              {(["reply", "note"] as const).map((m) => (
                <button key={m} type="button" role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
                  className={cn("rounded-lg px-3 py-1 text-sm font-medium text-muted-foreground hover:bg-muted", mode === m && "bg-muted text-foreground")}>
                  {m === "reply" ? "Reply" : "Internal note"}
                </button>
              ))}
            </div>
            {mode === "reply" && blocked ? (
              <p role="status" className="rounded-lg bg-muted p-3 text-sm">{blocked}</p>
            ) : (
              <>
                {mode === "note" && <p className="text-xs text-muted-foreground">Internal note, not sent. Only the practice team can see it.</p>}
                {mode === "reply" && templates.length > 0 && (
                  <div>
                    <label htmlFor="template-picker" className="sr-only">Insert a template</label>
                    <select id="template-picker" className={cn(inputClass, "w-full sm:w-64")} value="" disabled={composerDisabled} onChange={(e) => insertTemplate(e.target.value)}>
                      <option value="">Insert a template...</option>
                      {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </div>
                )}
                <label htmlFor="composer" className="sr-only">{mode === "reply" ? "Reply" : "Internal note"}</label>
                <textarea id="composer" className={cn(textareaClass, "min-h-28")} maxLength={4096} value={text} disabled={composerDisabled}
                  placeholder={mode === "reply" ? "Write a reply to the patient" : "Write a note for the practice team"}
                  onChange={(e) => { setText(e.target.value); if (!e.target.value) { setSuggestionId(null); setTemplateId(null); } }} />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">{text.length} / 4096</span>
                  <Button size="sm" disabled={composerDisabled || !text.trim()} onClick={send}>{mode === "reply" ? "Send" : "Add note"}</Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
