"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import type { TaskDto, TeamMemberDto } from "@/lib/patients/dto";
import { api, errorText, formatDateTime, inputClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { PatientCombobox, type PatientOption } from "@/components/patients/patient-combobox";
import { TASK_KINDS, TASK_KIND_LABELS, type TaskKind } from "@/lib/validation/patients";

export interface TaskPractitioner { id: string; displayName: string }

/** "General task" adds nothing next to a title, so it is the one kind that shows no badge. */
const kindLabel = (k: string) => (k === "manual" ? null : TASK_KIND_LABELS[k as TaskKind] ?? k);

export function TaskList({ tasks, team, practitioners, canEdit, userId }: {
  tasks: TaskDto[]; team: TeamMemberDto[]; practitioners: TaskPractitioner[]; canEdit: boolean; userId: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [patient, setPatient] = useState<PatientOption | null>(null);
  const practitionerName = (id: string | null) => (id ? practitioners.find((p) => p.id === id)?.displayName ?? "A practitioner" : null);
  const nameOf = (id: string | null) => (id ? (id === userId ? "You" : team.find((t) => t.userId === id)?.name ?? team.find((t) => t.userId === id)?.email ?? "Someone") : "Unassigned");

  async function mutate(method: string, url: string, body: unknown, ok: string): Promise<boolean> {
    setBusy(true); setError(null);
    const res = await api(method, url, body);
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return false; }
    toast.success(ok);
    router.refresh();
    return true;
  }

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const due = String(f.get("dueAt") ?? "");
    const ok = await mutate("POST", "/api/tasks", {
      title: String(f.get("title")),
      kind: String(f.get("kind")) || "manual",
      priority: String(f.get("priority")),
      dueAt: due ? new Date(due).toISOString() : null,
      patientId: patient?.id ?? null,
      assignedTo: String(f.get("assignedTo")) || null,
      assignedPractitionerId: String(f.get("assignedPractitionerId")) || null,
    }, "Task added");
    if (ok) { form.reset(); setPatient(null); setOpen(false); }
  }

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="space-y-3">
          <Button size="sm" onClick={() => setOpen((v) => !v)}>{open ? "Close" : "New task"}</Button>
          {open && (
            <form onSubmit={add} className="space-y-3 rounded-xl border bg-card p-4">
              <Field label="Task" htmlFor="nt-title"><Input id="nt-title" name="title" required maxLength={200} placeholder="e.g. Order new patient forms" /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Type" htmlFor="nt-kind">
                  <select id="nt-kind" name="kind" defaultValue="manual" className={inputClass}>
                    {TASK_KINDS.map((k) => <option key={k} value={k}>{TASK_KIND_LABELS[k]}</option>)}
                  </select>
                </Field>
                <Field label="Patient (optional)" htmlFor="nt-patient">
                  <PatientCombobox id="nt-patient" value={patient} onChange={setPatient} />
                </Field>
              </div>
              {/*
                * A separate selector from the team one: a practitioner owns a diary and need not
                * have a login, so the two are different kinds of thing (backlog 7.2).
                */}
              <Field
                label="Assign to a practitioner"
                htmlFor="nt-prac"
                hint={practitioners.length === 0 ? "No active practitioners yet." : "For work that belongs to a diary rather than to a login."}
              >
                <select id="nt-prac" name="assignedPractitionerId" defaultValue="" className={inputClass} disabled={practitioners.length === 0}>
                  <option value="">Not assigned</option>
                  {practitioners.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
                </select>
              </Field>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Due" htmlFor="nt-due"><Input id="nt-due" name="dueAt" type="datetime-local" /></Field>
                <Field label="Priority" htmlFor="nt-pri"><select id="nt-pri" name="priority" defaultValue="normal" className={inputClass}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></Field>
                <Field label="Assign to a team member" htmlFor="nt-as"><select id="nt-as" name="assignedTo" defaultValue="" className={inputClass}><option value="">Unassigned</option>{team.map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email}</option>)}</select></Field>
              </div>
              <FormError message={error} />
              <Button type="submit" size="sm" disabled={busy}>Add task</Button>
            </form>
          )}
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {tasks.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-muted-foreground">No tasks here. Tasks appear when the assistant hands a conversation to the team, when someone asks for an appointment, or when you add one.</p>
          ) : (
            <ul className="divide-y">
              {tasks.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 space-y-0.5">
                    <p className={t.status === "open" ? "text-sm font-medium" : "text-sm text-muted-foreground line-through"}>{t.title}</p>
                    <p className="text-xs text-muted-foreground">
                      {t.patientId && t.patientName ? <><Link href={`/dashboard/patients/${t.patientId}`} className="underline-offset-4 hover:underline">{t.patientName}</Link> · </> : null}
                      {t.dueAt ? `Due ${formatDateTime(t.dueAt)} · ` : ""}{nameOf(t.assignedTo)}
                      {t.assignedPractitionerId ? ` · ${practitionerName(t.assignedPractitionerId)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {kindLabel(t.kind) && <Badge variant="secondary">{kindLabel(t.kind)}</Badge>}
                    {/* Staff can now pick any kind, so the kind no longer says who created a task. */}
                    {t.origin === "automation" && <Badge variant="outline">Automatic</Badge>}
                    {t.priority === "high" && t.status === "open" && <Badge className="bg-warning text-warning-foreground hover:bg-warning">High priority</Badge>}
                    {canEdit && t.status === "open" && <Button size="xs" variant="outline" disabled={busy} onClick={() => mutate("PATCH", `/api/tasks/${t.id}`, { status: "done" }, "Task completed")}>Mark done</Button>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {!open && <FormError message={error} />}
    </div>
  );
}
