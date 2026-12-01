"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { PatientDetail, TaskDto, TeamMemberDto, TimelineEventDto } from "@/lib/patients/dto";
import { api, errorText, formatDateTime, inputClass } from "./api";
import { Field, FormError, humanise } from "./shared";

function useMutation() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(method: string, url: string, body: unknown, success: string): Promise<boolean> {
    setBusy(true); setError(null);
    const res = await api(method, url, body);
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return false; }
    toast.success(success);
    router.refresh();
    return true;
  }
  return { busy, error, run };
}

const teamName = (team: TeamMemberDto[], id: string | null) => (id ? team.find((t) => t.userId === id)?.name ?? team.find((t) => t.userId === id)?.email ?? "Someone" : "Unassigned");

// ---------------------------------------------------------------------------
const LEAD_STATUS: [string, string][] = [["new", "New"], ["contacted", "Contacted"], ["awaiting_patient", "Waiting for patient"], ["booked", "Booked"], ["lost", "Lost"], ["closed", "Closed"]];

function AssigneeSelect({ id, value, team, disabled, onChange }: { id: string; value: string | null; team: TeamMemberDto[]; disabled: boolean; onChange: (v: string | null) => void }) {
  return (
    <select id={id} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value || null)} className={inputClass}>
      <option value="">Unassigned</option>
      {team.map((t) => <option key={t.userId} value={t.userId}>{t.name ?? t.email} ({t.roleLabel})</option>)}
    </select>
  );
}

export function EnquiriesCard({ patient, team, canEdit }: { patient: PatientDetail; team: TeamMemberDto[]; canEdit: boolean }) {
  const { busy, error, run } = useMutation();
  const [interest, setInterest] = useState("");

  async function addLead(e: React.FormEvent) {
    e.preventDefault();
    if (await run("POST", `/api/patients/${patient.id}/leads`, { interest, source: "manual" }, "Enquiry added")) setInterest("");
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Enquiries</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        {patient.leads.length === 0 && <p className="text-sm text-muted-foreground">No enquiries yet.</p>}
        {patient.leads.map((l) => (
          <div key={l.id} className="space-y-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{l.interest ?? "General enquiry"} <span className="text-xs font-normal text-muted-foreground">· {humanise(l.source)} · {formatDateTime(l.createdAt)}</span></p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Status" htmlFor={`ls-${l.id}`}>
                <select id={`ls-${l.id}`} value={l.status} disabled={!canEdit || busy} onChange={(e) => run("PATCH", `/api/leads/${l.id}`, { status: e.target.value }, "Enquiry updated")} className={inputClass}>
                  {LEAD_STATUS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </select>
              </Field>
              <Field label="Looked after by" htmlFor={`la-${l.id}`}>
                <AssigneeSelect id={`la-${l.id}`} value={l.assignedTo} team={team} disabled={!canEdit || busy} onChange={(v) => run("PATCH", `/api/leads/${l.id}`, { assignedTo: v }, "Enquiry updated")} />
              </Field>
            </div>
            {l.activities.length > 0 && (
              <ul className="space-y-1 border-l-2 pl-3 text-sm">
                {l.activities.map((a) => (
                  <li key={a.id}><span className="text-muted-foreground">{formatDateTime(a.createdAt)} · {humanise(a.kind)}{a.createdBy ? ` · ${teamName(team, a.createdBy)}` : ""}</span>{a.body && <span className="block">{a.body}</span>}</li>
                ))}
              </ul>
            )}
            {canEdit && <ActivityForm leadId={l.id} />}
          </div>
        ))}
        {canEdit && (
          <form onSubmit={addLead} className="flex flex-wrap items-end gap-2 border-t pt-3">
            <div className="min-w-48 flex-1 space-y-1.5">
              <label htmlFor="new-lead" className="text-xs text-muted-foreground">New enquiry: what are they interested in?</label>
              <Input id="new-lead" value={interest} onChange={(e) => setInterest(e.target.value)} maxLength={200} placeholder="e.g. Check-up, whitening consultation" />
            </div>
            <Button type="submit" size="sm" disabled={busy}>Add enquiry</Button>
          </form>
        )}
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}

function ActivityForm({ leadId }: { leadId: string }) {
  const { busy, error, run } = useMutation();
  const [kind, setKind] = useState("note");
  const [body, setBody] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (await run("POST", `/api/leads/${leadId}/activities`, { kind, body }, "Note added")) setBody("");
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <label htmlFor={`ak-${leadId}`} className="text-xs text-muted-foreground">Add</label>
          <select id={`ak-${leadId}`} value={kind} onChange={(e) => setKind(e.target.value)} className={inputClass}>
            <option value="note">Note</option><option value="call">Phone call</option><option value="message">Message sent</option>
          </select>
        </div>
        <div className="min-w-48 flex-1 space-y-1.5">
          <label htmlFor={`ab-${leadId}`} className="text-xs text-muted-foreground">Administrative note (no clinical information)</label>
          <Input id={`ab-${leadId}`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} required />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={busy}>Save</Button>
      </div>
      <FormError message={error} />
    </form>
  );
}

// ---------------------------------------------------------------------------
export function PatientTasksCard({ patient, team, canEdit }: { patient: PatientDetail; team: TeamMemberDto[]; canEdit: boolean }) {
  const { busy, error, run } = useMutation();
  const [open, setOpen] = useState(false);
  const openTasks = patient.tasks.filter((t) => t.status === "open");
  const doneTasks = patient.tasks.filter((t) => t.status !== "open");

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const due = String(f.get("dueAt") ?? "");
    const ok = await run("POST", "/api/tasks", {
      patientId: patient.id, title: String(f.get("title")), priority: String(f.get("priority")),
      dueAt: due ? new Date(due).toISOString() : null, assignedTo: String(f.get("assignedTo")) || null,
    }, "Task added");
    if (ok) { form.reset(); setOpen(false); }
  }

  const row = (t: TaskDto) => (
    <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <div className="min-w-0">
        <p className={t.status === "open" ? "font-medium" : "text-muted-foreground line-through"}>{t.title}</p>
        <p className="text-xs text-muted-foreground">
          {t.dueAt ? `Due ${formatDateTime(t.dueAt)} · ` : ""}{teamName(team, t.assignedTo)}
        </p>
      </div>
      <span className="flex items-center gap-2">
        {t.priority === "high" && t.status === "open" && <Badge className="bg-warning text-warning-foreground hover:bg-warning">High priority</Badge>}
        {canEdit && t.status === "open" && <Button size="xs" variant="outline" disabled={busy} onClick={() => run("PATCH", `/api/tasks/${t.id}`, { status: "done" }, "Task completed")}>Mark done</Button>}
      </span>
    </li>
  );

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">Tasks</CardTitle>
        {canEdit && <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)}>{open ? "Close" : "Add task"}</Button>}
      </CardHeader>
      <CardContent className="space-y-3">
        {open && (
          <form onSubmit={add} className="space-y-3 rounded-lg border p-3">
            <Field label="Task" htmlFor="t-title"><Input id="t-title" name="title" required maxLength={200} placeholder="e.g. Call back about appointment times" /></Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Due" htmlFor="t-due"><Input id="t-due" name="dueAt" type="datetime-local" /></Field>
              <Field label="Priority" htmlFor="t-pri"><select id="t-pri" name="priority" defaultValue="normal" className={inputClass}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></Field>
              <Field label="Assign to" htmlFor="t-assign">
                <select id="t-assign" name="assignedTo" defaultValue="" className={inputClass}><option value="">Unassigned</option>{team.map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email}</option>)}</select>
              </Field>
            </div>
            <FormError message={error} />
            <Button type="submit" size="sm" disabled={busy}>Add task</Button>
          </form>
        )}
        {openTasks.length === 0 && !open && <p className="text-sm text-muted-foreground">No open tasks.</p>}
        <ul className="divide-y">{openTasks.map(row)}</ul>
        {doneTasks.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Completed and cancelled ({doneTasks.length})</summary>
            <ul className="divide-y">{doneTasks.map(row)}</ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
const PAGE = 30;
const ICON: Record<string, string> = { message_in: "↘", message_out: "↗", consent: "✓", lead: "★", lead_activity: "✎", appointment_request: "📅", task_created: "☐", task_done: "☑", handover: "!", patient_created: "+" };

export function Timeline({ patientId, initial, team }: { patientId: string; initial: TimelineEventDto[]; team: TeamMemberDto[] }) {
  const [events, setEvents] = useState(initial);
  const [more, setMore] = useState(initial.length >= PAGE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadMore() {
    setLoading(true); setError(null);
    const res = await api<TimelineEventDto[]>("GET", `/api/patients/${patientId}/timeline?limit=${PAGE}&offset=${events.length}`);
    setLoading(false);
    if (!res.ok) { setError(errorText(res)); return; }
    setEvents((cur) => [...cur, ...res.data]);
    setMore(res.data.length >= PAGE);
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Activity</CardTitle></CardHeader>
      <CardContent>
        {events.length === 0 ? <p className="text-sm text-muted-foreground">Nothing has happened yet.</p> : (
          <ol className="space-y-3">
            {events.map((e, i) => (
              <li key={`${e.refId}-${e.kind}-${i}`} className="flex gap-3 text-sm">
                <span aria-hidden className="mt-0.5 w-4 shrink-0 text-center text-muted-foreground">{ICON[e.kind] ?? "•"}</span>
                <div className="min-w-0">
                  <p className="font-medium">{e.title}</p>
                  {e.detail && <p className="break-words text-muted-foreground">{e.detail}</p>}
                  <p className="text-xs text-muted-foreground">{formatDateTime(e.occurredAt)}{e.actorUserId ? ` · ${teamName(team, e.actorUserId)}` : ""}</p>
                </div>
              </li>
            ))}
          </ol>
        )}
        <FormError message={error} />
        {more && <Button className="mt-4" size="sm" variant="outline" disabled={loading} onClick={loadMore}>{loading ? "Loading…" : "Load more"}</Button>}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
export function DataRightsCard({ patient, canExport, canErase }: { patient: PatientDetail; canExport: boolean; canErase: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("patient_request");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canExport && !canErase) return null;

  async function erase() {
    setBusy(true); setError(null);
    const res = await api("POST", `/api/patients/${patient.id}/erase`, { reason, confirm: true });
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success("Patient erased");
    router.push("/dashboard/patients");
    router.refresh();
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Data rights</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        {canExport && (
          <div className="space-y-1">
            <Button size="sm" variant="outline" nativeButton={false} render={<a href={`/api/patients/${patient.id}/export`} download />}>Export this patient&apos;s data</Button>
            <p className="text-xs text-muted-foreground">Downloads everything held about this patient (for a subject access request). The export is recorded in the audit log.</p>
          </div>
        )}
        {canErase && (
          <div className="space-y-2 border-t pt-3">
            {!open ? (
              <Button size="sm" variant="destructive" onClick={() => setOpen(true)}>Erase patient…</Button>
            ) : (
              <div role="alertdialog" aria-labelledby="erase-title" className="space-y-3 rounded-lg border border-destructive/40 p-3">
                <h3 id="erase-title" className="text-sm font-semibold text-destructive">Permanently erase {patient.displayName}</h3>
                <p className="text-sm">This cannot be undone. It deletes the patient record, contact details, consent history, enquiries, tasks, and all WhatsApp messages with them. Clinical records held in your practice system are not affected. A short entry (no personal details) stays in the audit log.</p>
                <Field label="Reason" htmlFor="erase-reason">
                  <select id="erase-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={inputClass}>
                    <option value="patient_request">Patient asked us to erase their data</option><option value="retention_expired">Retention period ended</option><option value="duplicate">Duplicate record</option><option value="other">Other</option>
                  </select>
                </Field>
                <Field label={`Type "${patient.displayName}" to confirm`} htmlFor="erase-confirm">
                  <Input id="erase-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                </Field>
                <FormError message={error} />
                <div className="flex gap-2">
                  <Button size="sm" variant="destructive" disabled={busy || typed.trim() !== patient.displayName} onClick={erase}>{busy ? "Erasing…" : "Erase permanently"}</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setOpen(false); setTyped(""); }}>Cancel</Button>
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

