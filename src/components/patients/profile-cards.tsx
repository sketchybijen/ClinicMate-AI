"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import type { PatientDetail } from "@/lib/patients/dto";
import { api, errorText, formatDate, formatDateTime, inputClass, textareaClass } from "./api";
import { Field, FormError, SOURCE_LABELS, humanise } from "./shared";

/** Run a mutation, toast the outcome, refresh the server data. */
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
  return { busy, error, setError, run };
}

// ---------------------------------------------------------------------------
export function DetailsCard({ patient, canEdit }: { patient: PatientDetail; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useMutation();

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    const status = get("status");
    if (status === "archived" && patient.status !== "archived" && !window.confirm("Archive this patient? They will be hidden from the patient list and will not be matched to new WhatsApp messages.")) return;
    const ok = await run("PATCH", `/api/patients/${patient.id}`, {
      firstName: get("firstName"), lastName: get("lastName"), preferredName: get("preferredName"), dateOfBirth: get("dateOfBirth"), status,
    }, "Details saved");
    if (ok) setEditing(false);
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">Details</CardTitle>
        {canEdit && !editing && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>}
      </CardHeader>
      <CardContent>
        {!editing ? (
          <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
            <dt className="text-muted-foreground">First name</dt><dd>{patient.firstName ?? "—"}</dd>
            <dt className="text-muted-foreground">Last name</dt><dd>{patient.lastName ?? "—"}</dd>
            <dt className="text-muted-foreground">Preferred name</dt><dd>{patient.preferredName ?? "—"}</dd>
            <dt className="text-muted-foreground">Date of birth</dt><dd>{patient.dateOfBirth ? formatDate(patient.dateOfBirth) : "—"}</dd>
            <dt className="text-muted-foreground">Added</dt><dd>{formatDateTime(patient.createdAt)} · {SOURCE_LABELS[patient.source] ?? patient.source}</dd>
          </dl>
        ) : (
          <form onSubmit={save} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="First name" htmlFor="d-first"><Input id="d-first" name="firstName" defaultValue={patient.firstName ?? ""} /></Field>
              <Field label="Last name" htmlFor="d-last"><Input id="d-last" name="lastName" defaultValue={patient.lastName ?? ""} /></Field>
              <Field label="Preferred name" htmlFor="d-pref"><Input id="d-pref" name="preferredName" defaultValue={patient.preferredName ?? ""} /></Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Date of birth" htmlFor="d-dob"><Input id="d-dob" name="dateOfBirth" type="date" defaultValue={patient.dateOfBirth ?? ""} /></Field>
              <Field label="Status" htmlFor="d-status">
                <select id="d-status" name="status" defaultValue={patient.status} className={inputClass}>
                  <option value="enquiry">Enquiry</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option>
                </select>
              </Field>
            </div>
            <FormError message={error} />
            <div className="flex gap-2">
              <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
export function ContactsCard({ patient, canEdit }: { patient: PatientDetail; canEdit: boolean }) {
  const { busy, error, run } = useMutation();
  const [kind, setKind] = useState("mobile");
  const [value, setValue] = useState("");

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (await run("POST", `/api/patients/${patient.id}/contacts`, { kind, value, isPrimary: false }, "Contact added")) setValue("");
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Contact details</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y text-sm">
          {patient.waId && (
            <li className="flex items-center justify-between gap-2 py-2">
              <span>+{patient.waId}</span><Badge variant="secondary">WhatsApp</Badge>
            </li>
          )}
          {patient.contacts.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 break-all">{c.value} <span className="text-xs text-muted-foreground">({humanise(c.kind)}{c.source !== "manual" ? `, ${SOURCE_LABELS[c.source] ?? c.source}` : ""})</span></span>
              <span className="flex items-center gap-1">
                {c.isPrimary && <Badge variant="secondary">Main</Badge>}
                {canEdit && !c.isPrimary && <Button size="xs" variant="ghost" disabled={busy} onClick={() => run("PATCH", `/api/patients/${patient.id}/contacts/${c.id}`, { isPrimary: true }, "Main contact updated")}>Make main</Button>}
                {canEdit && <Button size="xs" variant="ghost" disabled={busy} onClick={() => window.confirm(`Remove ${c.value}?`) && run("DELETE", `/api/patients/${patient.id}/contacts/${c.id}`, undefined, "Contact removed")}>Remove</Button>}
              </span>
            </li>
          ))}
          {!patient.waId && patient.contacts.length === 0 && <li className="py-2 text-muted-foreground">No contact details yet.</li>}
        </ul>
        {canEdit && (
          <form onSubmit={add} className="flex flex-wrap items-end gap-2">
            <div className="space-y-1.5">
              <label htmlFor="c-kind" className="text-xs text-muted-foreground">Type</label>
              <select id="c-kind" value={kind} onChange={(e) => setKind(e.target.value)} className={inputClass}>
                <option value="mobile">Mobile</option><option value="phone">Phone</option><option value="email">Email</option>
              </select>
            </div>
            <div className="min-w-48 flex-1 space-y-1.5">
              <label htmlFor="c-value" className="text-xs text-muted-foreground">{kind === "email" ? "Email address" : "Phone number"}</label>
              <Input id="c-value" value={value} onChange={(e) => setValue(e.target.value)} type={kind === "email" ? "email" : "tel"} required />
            </div>
            <Button type="submit" size="sm" disabled={busy}>Add</Button>
          </form>
        )}
        <FormError message={error} />
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
export function PreferencesCard({ patient, canEdit }: { patient: PatientDetail; canEdit: boolean }) {
  const { busy, error, run } = useMutation();
  const p = patient.preferences;

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    await run("PUT", `/api/patients/${patient.id}/preferences`, {
      preferredChannel: get("preferredChannel") || null, preferredLanguage: get("preferredLanguage") || null, contactNotes: get("contactNotes") || null,
    }, "Preferences saved");
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Contact preferences</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-3" key={JSON.stringify(p)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Preferred channel" htmlFor="p-channel">
              <select id="p-channel" name="preferredChannel" defaultValue={p?.preferredChannel ?? ""} disabled={!canEdit} className={inputClass}>
                <option value="">No preference</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option><option value="phone">Phone call</option><option value="sms">Text message</option>
              </select>
            </Field>
            <Field label="Language" htmlFor="p-lang"><Input id="p-lang" name="preferredLanguage" defaultValue={p?.preferredLanguage ?? ""} disabled={!canEdit} /></Field>
          </div>
          <Field label="Contact notes" htmlFor="p-notes" hint="Administrative notes only. Do not record clinical or health information.">
            <textarea id="p-notes" name="contactNotes" defaultValue={p?.contactNotes ?? ""} maxLength={500} disabled={!canEdit} className={textareaClass} />
          </Field>
          <FormError message={error} />
          {canEdit && <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save preferences"}</Button>}
        </form>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
const PURPOSES = [
  ["service_messages", "Service messages"], ["reminders", "Appointment reminders"], ["marketing", "Marketing"], ["recall", "Recall invitations"], ["all_messages", "All messages"],
] as const;
const CHANNELS = [["whatsapp", "WhatsApp"], ["email", "Email"], ["sms", "Text message"], ["phone", "Phone"], ["all", "Every channel"]] as const;
const SOURCES = [
  ["patient_message", "Patient agreed in a message"], ["signed_form", "Signed form"], ["online_form", "Online form"], ["verbal_recorded", "Said so (recorded by staff)"],
  ["email_reply", "Email reply"], ["staff_recorded", "Staff note (withdrawals only)"],
] as const;
const label = (list: readonly (readonly [string, string])[], key: string) => list.find((x) => x[0] === key)?.[1] ?? humanise(key);

export function ConsentCard({ patient, canEdit }: { patient: PatientDetail; canEdit: boolean }) {
  const { busy, error, run } = useMutation();
  const [purpose, setPurpose] = useState("reminders");
  const [status, setStatus] = useState("granted");
  const allMessages = purpose === "all_messages";

  async function record(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await run("POST", `/api/patients/${patient.id}/consent`, {
      purpose, channel: allMessages ? "all" : String(f.get("channel")), status, source: String(f.get("source")), evidence: String(f.get("evidence") ?? "").trim(),
    }, "Consent recorded");
    if (ok) e.currentTarget.reset();
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Consent</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          Imported or synced contact details are NOT consent. Record consent only when the patient has agreed, and write down how.
        </p>
        {patient.optedOut && <p role="status" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">This patient has opted out of all messages{patient.optedOutAt ? ` (${formatDateTime(patient.optedOutAt)})` : ""}. No automatic messages will be sent.</p>}
        {patient.consent.length === 0 ? (
          <p className="text-sm text-muted-foreground">No consent has been recorded. The patient can still be replied to when they message us.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-muted-foreground"><tr><th scope="col" className="py-1 pr-3 font-medium">Purpose</th><th scope="col" className="py-1 pr-3 font-medium">Channel</th><th scope="col" className="py-1 pr-3 font-medium">Now</th><th scope="col" className="py-1 font-medium">Source</th></tr></thead>
              <tbody className="divide-y">
                {patient.consent.map((c) => (
                  <tr key={`${c.purpose}-${c.channel}`}>
                    <td className="py-1.5 pr-3">{label(PURPOSES, c.purpose)}</td>
                    <td className="py-1.5 pr-3">{label(CHANNELS, c.channel)}</td>
                    <td className="py-1.5 pr-3"><Badge variant={c.status === "granted" ? "default" : "secondary"} className={c.status === "granted" ? "bg-success text-success-foreground" : ""}>{c.status === "granted" ? "Agreed" : "Withdrawn"}</Badge></td>
                    <td className="py-1.5 text-muted-foreground">{humanise(c.source)} · {formatDate(c.recordedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canEdit && (
          <form onSubmit={record} className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-medium">Record consent or a withdrawal</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="For" htmlFor="k-purpose">
                <select id="k-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)} className={inputClass}>{PURPOSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
              </Field>
              <Field label="Channel" htmlFor="k-channel">
                {allMessages ? (
                  <select id="k-channel" disabled className={inputClass}><option>Every channel</option></select>
                ) : (
                  <select id="k-channel" name="channel" defaultValue="whatsapp" className={inputClass}>
                    {CHANNELS.filter(([v]) => v !== "all").map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                )}
              </Field>
              <Field label="Patient has" htmlFor="k-status">
                <select id="k-status" value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass}><option value="granted">Agreed</option><option value="withdrawn">Withdrawn</option></select>
              </Field>
            </div>
            <Field label="How did they tell us?" htmlFor="k-source">
              <select id="k-source" name="source" defaultValue="patient_message" className={inputClass}>
                {SOURCES.filter(([v]) => status === "withdrawn" || v !== "staff_recorded").map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
            <Field label={status === "granted" ? "Evidence (required)" : "Note (optional)"} htmlFor="k-evidence" hint="For example: Replied YES to the reminders question on WhatsApp, 1 Dec 2026.">
              <Input id="k-evidence" name="evidence" required={status === "granted"} maxLength={500} />
            </Field>
            <FormError message={error} />
            <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Record"}</Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
export function ExternalIdsCard({ patient }: { patient: PatientDetail }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Practice system records</CardTitle></CardHeader>
      <CardContent>
        {patient.externalIds.length === 0 ? (
          <p className="text-sm text-muted-foreground">Not linked to a record in another practice system.</p>
        ) : (
          <ul className="divide-y text-sm">
            {patient.externalIds.map((e) => (
              <li key={e.id} className="space-y-0.5 py-2">
                <p className="font-medium">{humanise(e.system)}: <span className="font-normal">{e.externalId}</span> <Badge variant={e.syncStatus === "synced" ? "secondary" : "destructive"}>{humanise(e.syncStatus)}</Badge></p>
                <p className="text-xs text-muted-foreground">Last synced {formatDateTime(e.lastSyncedAt)} · Source of truth: {e.sourceOfTruth === "external" ? "the practice system" : "ClinicMate"}</p>
                {e.lastError && <p className="text-xs text-destructive">{e.lastError}</p>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
