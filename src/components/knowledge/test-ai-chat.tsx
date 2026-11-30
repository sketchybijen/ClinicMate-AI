"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarCheck, FlaskConical, Search, ShieldAlert, Sparkles, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { REASON_LABELS } from "@/lib/knowledge/resolve";
import { api, errorText } from "./api";
import { selectClass } from "./ui";

interface Analysis {
  reply: string;
  intent: string;
  usedKnowledge: { kind: string; label: string }[];
  knowledgeUsed: boolean;
  /** Knowledge v2 detail, when the API provides it: which item, from which scope, at which version. */
  usedItems?: { title: string; kind?: string; scope?: string; locationName?: string | null; versionNo?: number }[];
  /** Knowledge that exists but was left out, and why (for example expired, staff only, awaiting clinical review). */
  notUsed?: { title: string; reason: string }[];
  escalation: { wouldEscalate: false } | { wouldEscalate: true; reason: string; pausesAi: boolean; explanation: string; ruleBased: boolean };
  appointment: { wouldCreateRequest: false } | { wouldCreateRequest: true; fields: { service_name: string; customer_name: string; preferred_date: string; preferred_time: string } };
  collectedFields: Record<string, string>;
  retrieved?: { searchTerms?: string[]; services?: number; faqs?: string[]; notes?: string[] };
  engine: { provider: string; model: string; promptVersion: string; modelCalled: boolean };
  knowledgeSource: string;
  aiMode: "mock" | "live";
}
interface Turn { role: "user" | "assistant"; content: string; analysis?: Analysis }

const STARTERS = [
  "How much is a check-up?", "What about the hygienist?", "What time do you open?", "Do you take walk-ins?", "Do you offer payment plans?",
  "Is there anywhere to park?", "Do you offer emergency appointments?", "I have toothache", "Can I speak to a person?", "I'd like to book an appointment",
];

const kindLabel: Record<string, string> = { service: "Service", faq: "FAQ", note: "Practice information", policy: "Policy", hours: "Hours", address: "Address", item: "Knowledge" };

const scopeLabel = (scope: string, locationName?: string | null) =>
  scope === "organisation" ? "shared" : scope === "location" ? (locationName ?? "location") : "this practice";

/** The API sends a reason key (for example "expired"); show the plain-language wording when we know it. */
const reasonLabel = (reason: string) => (REASON_LABELS as Record<string, string>)[reason] ?? reason.replace(/_/g, " ");

/**
 * Test Your AI Receptionist. A private test conversation: nothing is saved, nothing is sent, and no
 * patient, conversation or appointment request is created. Shows what the AI used from your
 * knowledge and what it would do (hand over, ask the team to follow up, or create a request).
 */
export function TestAiChat({ locations = [] }: { locations?: { id: string; name: string; isPrimary?: boolean }[] }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [collected, setCollected] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState(false);
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [turns.length]);

  async function send(message: string) {
    const trimmed = message.trim();
    if (!trimmed || busy) return;
    const next: Turn[] = [...turns, { role: "user", content: trimmed }];
    setTurns(next); setText(""); setBusy(true);
    const r = await api<Analysis>("POST", "/api/knowledge/test", { messages: next.map(({ role, content }) => ({ role, content })), collected, preview, ...(locationId ? { locationId } : {}) });
    setBusy(false);
    if (!r.ok) { toast.error(errorText(r)); setTurns(turns); return; }
    setTurns([...next, { role: "assistant", content: r.data.reply, analysis: r.data }]);
    setCollected(r.data.collectedFields ?? {});
  }

  const last = [...turns].reverse().find((t) => t.analysis)?.analysis;
  return (
    <div className="space-y-4">
      <div role="status" className="flex gap-3 rounded-xl border border-warning-foreground/20 bg-warning p-4 text-sm text-warning-foreground">
        <FlaskConical className="mt-0.5 size-4 shrink-0" />
        <p>
          <strong>This is a test conversation.</strong> Nothing is saved or sent, and no real patient, conversation or appointment request is created.
          {last?.aiMode === "mock" && " The AI engine here is an offline stand-in for testing, not the real language model, so wording will differ from live conversations."}
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Card className="flex h-[640px] flex-col">
          <CardHeader className="flex-row items-center justify-between gap-3 space-y-0 border-b pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><UserRound className="size-4" /> Pretend to be a patient</CardTitle>
            <Button variant="outline" size="sm" onClick={() => { setTurns([]); setCollected({}); }} disabled={turns.length === 0}>Start over</Button>
          </CardHeader>
          <CardContent className="flex min-h-0 flex-1 flex-col p-0">
            <div className="flex-1 space-y-4 overflow-y-auto bg-muted/30 p-4">
              {turns.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">Ask a question the way a patient would. You can carry on the conversation with follow-ups.</p>}
              {turns.map((t, i) => (
                <div key={i} className={cn("flex", t.role === "user" ? "justify-end" : "justify-start")}>
                  <div className="max-w-[85%] space-y-2">
                    <div className={cn("rounded-2xl px-3.5 py-2 text-sm", t.role === "user" ? "bg-success text-success-foreground" : "border bg-card")}>
                      <p className="whitespace-pre-wrap">{t.content}</p>
                    </div>
                    {t.analysis && <AnalysisCard a={t.analysis} />}
                  </div>
                </div>
              ))}
              {busy && <p className="text-center text-xs text-muted-foreground">Thinking…</p>}
              <div ref={bottom} />
            </div>
            <form onSubmit={(e) => { e.preventDefault(); void send(text); }} className="flex gap-2 border-t p-3">
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type as the patient…" aria-label="Test message" disabled={busy} />
              <Button type="submit" disabled={busy || !text.trim()}>Send</Button>
            </form>
          </CardContent>
        </Card>

        <div className="space-y-4">
          {locations.length > 1 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Which location is the patient asking?</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <label htmlFor="test-location" className="sr-only">Location</label>
                <select id="test-location" className={selectClass} value={locationId} onChange={(e) => { setLocationId(e.target.value); setTurns([]); setCollected({}); }}>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
                <p className="text-xs text-muted-foreground">Location-specific information replaces the practice-wide version for that site. Changing location starts a new test.</p>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Which information to use</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <label className="flex items-start gap-2"><Switch checked={preview} onCheckedChange={setPreview} /> <span>Include my unpublished changes</span></label>
              <p className="text-xs text-muted-foreground">{preview ? "Previewing: drafts are included so you can try a change before publishing. Patients do not see them." : "Published information only: exactly what real patients get."}</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Try a question</CardTitle></CardHeader>
            <CardContent className="flex flex-wrap gap-1.5">
              {STARTERS.map((s) => <button key={s} type="button" onClick={() => void send(s)} disabled={busy} className="rounded-full border px-2.5 py-1 text-left text-xs hover:bg-muted disabled:opacity-50">{s}</button>)}
            </CardContent>
          </Card>
          {Object.keys(collected).length > 0 && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-sm">Booking details gathered so far</CardTitle></CardHeader>
              <CardContent><pre className="overflow-x-auto rounded-md bg-muted p-2 text-xs">{JSON.stringify(collected, null, 1)}</pre></CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function AnalysisCard({ a }: { a: Analysis }) {
  return (
    <div className="space-y-2 rounded-xl border border-dashed bg-card/60 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <Sparkles className="size-3.5 text-muted-foreground" />
        {a.usedItems?.length
          ? a.usedItems.map((u, i) => (
            <Badge key={`${u.title}${i}`} className="bg-success text-success-foreground hover:bg-success">
              {u.kind ? `${kindLabel[u.kind] ?? u.kind}: ` : ""}{u.title}{u.scope ? ` · ${scopeLabel(u.scope, u.locationName)}` : ""}{u.versionNo ? ` · v${u.versionNo}` : ""}
            </Badge>
          ))
          : a.knowledgeUsed
            ? a.usedKnowledge.map((s) => <Badge key={`${s.kind}${s.label}`} className="bg-success text-success-foreground hover:bg-success">{kindLabel[s.kind] ?? s.kind}: {s.label}</Badge>)
            : <Badge variant="secondary">No practice information used</Badge>}
      </div>
      {a.notUsed && a.notUsed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-muted-foreground">Left out ({a.notUsed.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">
            {a.notUsed.map((n, i) => <li key={`${n.title}${i}`}><span className="text-foreground">{n.title}:</span> {reasonLabel(n.reason)}</li>)}
          </ul>
        </details>
      )}

      {a.escalation.wouldEscalate ? (
        <div className="flex gap-2 rounded-lg bg-warning p-2 text-warning-foreground">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
          <p><strong>Would escalate: {a.escalation.reason.replace(/_/g, " ")}.</strong> {a.escalation.explanation}{a.escalation.ruleBased ? " (Caught by a safety rule before the AI was asked.)" : ""}</p>
        </div>
      ) : <p className="text-muted-foreground">No escalation: the AI would answer this itself.</p>}

      {a.appointment.wouldCreateRequest && (
        <div className="flex gap-2 rounded-lg bg-success p-2 text-success-foreground">
          <CalendarCheck className="mt-0.5 size-3.5 shrink-0" />
          <p><strong>Would create a PENDING appointment request:</strong> {a.appointment.fields.service_name}, {a.appointment.fields.preferred_date}, {a.appointment.fields.preferred_time} for {a.appointment.fields.customer_name}. Your team confirms it; nothing is booked automatically.</p>
        </div>
      )}

      <details>
        <summary className="flex cursor-pointer items-center gap-1.5 text-muted-foreground"><Search className="size-3.5" /> What the AI looked at</summary>
        <div className="mt-2 space-y-1 text-muted-foreground">
          <p>Intent: {a.intent.replace(/_/g, " ")}. Knowledge: {a.knowledgeSource}.</p>
          <p>Searched for: {a.retrieved?.searchTerms?.join(", ") || "nothing"}.</p>
          <p>Considered {a.retrieved?.services ?? 0} services{a.retrieved?.faqs?.length ? `, FAQs: ${a.retrieved.faqs.join("; ")}` : ""}{a.retrieved?.notes?.length ? `, notes: ${a.retrieved.notes.join("; ")}` : ""}.</p>
          <p>Engine: {a.engine.provider === "mock" ? "offline stand-in" : a.engine.provider} ({a.engine.model}), prompt {a.engine.promptVersion}{a.engine.modelCalled ? "" : ", model not called"}.</p>
        </div>
      </details>
    </div>
  );
}
