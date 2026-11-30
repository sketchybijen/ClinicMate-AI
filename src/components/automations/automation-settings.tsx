"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { TeamMemberDto } from "@/lib/patients/dto";
import { api, errorText, inputClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";

type Priority = "low" | "normal" | "high";
interface Rule { ruleType: string; title: string; description: string; enabled: boolean; thresholdHours: number; priority: Priority; assignedTo: string | null; isDefault: boolean }
interface RunCounts { unanswered_enquiry?: number; new_lead_no_contact?: number; awaiting_patient_chase?: number }

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function RuleCard({ rule, team, canEdit, onSaved }: { rule: Rule; team: TeamMemberDto[]; canEdit: boolean; onSaved: (rules: Rule[]) => void }) {
  const [enabled, setEnabled] = useState(rule.enabled);
  const [hours, setHours] = useState(String(rule.thresholdHours));
  const [priority, setPriority] = useState<Priority>(rule.priority);
  const [assignedTo, setAssignedTo] = useState(rule.assignedTo ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = `au-${rule.ruleType}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = Number(hours);
    if (!Number.isInteger(n) || n < 1 || n > 1440) { setError("Enter a whole number of hours between 1 and 1440."); return; }
    setBusy(true); setError(null);
    const res = await api<Rule[]>("PUT", "/api/automations", { ruleType: rule.ruleType, enabled, thresholdHours: n, priority, assignedTo: assignedTo || null });
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success("Rule saved");
    if (Array.isArray(res.data)) onSaved(res.data);
  }

  return (
    <Card>
      <form onSubmit={save}>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <CardTitle className="text-base"><label htmlFor={`${id}-on`}>{rule.title}</label></CardTitle>
            <Switch id={`${id}-on`} checked={enabled} disabled={!canEdit} onCheckedChange={setEnabled} aria-label={`${rule.title}: ${enabled ? "on" : "off"}`} />
          </div>
          <CardDescription>{rule.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="After (hours)" htmlFor={`${id}-h`}><Input id={`${id}-h`} type="number" min={1} max={1440} step={1} value={hours} disabled={!canEdit} onChange={(e) => setHours(e.target.value)} /></Field>
            <Field label="Task priority" htmlFor={`${id}-p`}>
              <select id={`${id}-p`} className={inputClass} value={priority} disabled={!canEdit} onChange={(e) => setPriority(e.target.value as Priority)}>
                <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
              </select>
            </Field>
            <Field label="Assign to" htmlFor={`${id}-a`}>
              <select id={`${id}-a`} className={inputClass} value={assignedTo} disabled={!canEdit} onChange={(e) => setAssignedTo(e.target.value)}>
                <option value="">None</option>
                {team.map((m) => <option key={m.userId} value={m.userId}>{m.name ?? m.email}</option>)}
              </select>
            </Field>
          </div>
          <FormError message={error} />
          {canEdit && <Button type="submit" size="sm" disabled={busy}>Save</Button>}
        </CardContent>
      </form>
    </Card>
  );
}

export function AutomationSettings({ team, canEdit }: { team: TeamMemberDto[]; canEdit: boolean }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [counts, setCounts] = useState<RunCounts | null>(null);

  useEffect(() => {
    let live = true;
    api<Rule[]>("GET", "/api/automations").then((res) => {
      if (!live) return;
      if (res.ok) setRules(res.data ?? []); else setLoadError(res.message);
    });
    return () => { live = false; };
  }, []);

  async function runNow() {
    setRunning(true); setRunError(null); setCounts(null);
    const res = await api<RunCounts>("POST", "/api/automations/run");
    setRunning(false);
    if (!res.ok) { setRunError(errorText(res)); return; }
    setCounts(res.data ?? {});
  }

  const total = counts ? (counts.unanswered_enquiry ?? 0) + (counts.new_lead_no_contact ?? 0) + (counts.awaiting_patient_chase ?? 0) : 0;

  return (
    <div className="space-y-6">
      <div role="note" className="rounded-xl border bg-muted/50 p-4 text-sm">
        <p><strong>Automations only create follow-up tasks for your team. They never send messages to patients.</strong></p>
        <p className="mt-1 text-muted-foreground">Runs automatically once a day (and when you press Check now).</p>
      </div>

      {loadError && <FormError message={loadError} />}
      {!rules && !loadError && <p role="status" className="text-sm text-muted-foreground">Loading rules...</p>}
      {rules?.map((r) => <RuleCard key={r.ruleType} rule={r} team={team} canEdit={canEdit} onSaved={setRules} />)}
      {!canEdit && rules && <p className="text-sm text-muted-foreground">Only the practice owner or a manager can change automations.</p>}

      {canEdit && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Check now</CardTitle>
            <CardDescription>Look for anything that needs following up right away instead of waiting for the daily run.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button size="sm" variant="outline" disabled={running} onClick={runNow}>{running ? "Checking..." : "Check now"}</Button>
            <FormError message={runError} />
            {counts && (
              <div role="status" className="text-sm">
                {total === 0 ? <p>Nothing needs following up right now. No tasks were created.</p> : (
                  <ul className="list-disc pl-5">
                    <li>{plural(counts.unanswered_enquiry ?? 0, "task", "tasks")} created for unanswered messages</li>
                    <li>{plural(counts.new_lead_no_contact ?? 0, "task", "tasks")} created for new enquiries with no contact</li>
                    <li>{plural(counts.awaiting_patient_chase ?? 0, "task", "tasks")} created for patients we are waiting on</li>
                  </ul>
                )}
                <p className="mt-2"><Link href="/dashboard/tasks" className="underline underline-offset-4">View tasks</Link></p>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
