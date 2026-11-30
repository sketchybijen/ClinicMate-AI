"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { MatchCandidateDto } from "@/lib/patients/dto";
import { api, errorText, formatDate, inputClass } from "./api";
import { Field, FormError, StatusBadge } from "./shared";

export function NewPatientForm() {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<MatchCandidateDto[] | null>(null);
  const [body, setBody] = useState<Record<string, unknown> | null>(null);

  async function submit(payload: Record<string, unknown>) {
    setSaving(true);
    setError(null);
    const res = await api<{ patientId: string }>("POST", "/api/patients", payload);
    setSaving(false);
    if (res.ok) {
      toast.success("Patient added");
      router.push(`/dashboard/patients/${res.data.patientId}`);
      router.refresh();
      return;
    }
    if (res.status === 409 && res.code === "possible_duplicate" && Array.isArray(res.details)) {
      setDuplicates(res.details as MatchCandidateDto[]);
      setBody(payload);
      return;
    }
    setError(errorText(res));
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    setDuplicates(null);
    void submit({
      firstName: get("firstName"), lastName: get("lastName"), preferredName: get("preferredName"), dateOfBirth: get("dateOfBirth"),
      mobile: get("mobile"), phone: get("phone"), email: get("email"), status: get("status") || "active",
    });
  }

  return (
    <div className="space-y-6">
      {duplicates && (
        <section aria-labelledby="dupes" className="space-y-3 rounded-xl border border-warning bg-warning/20 p-4">
          <h2 id="dupes" className="font-semibold">This patient may already exist</h2>
          <p className="text-sm text-muted-foreground">Check these records before creating a new one. Duplicate records split a patient&apos;s history.</p>
          <ul className="divide-y rounded-lg border bg-card">
            {duplicates.map((c) => (
              <li key={c.patientId} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium">{c.displayName} <StatusBadge status={c.status} /></p>
                  <p className="text-xs text-muted-foreground">{c.dateOfBirth ? `Born ${formatDate(c.dateOfBirth)} · ` : ""}{c.reasons.join(", ") || "Similar details"}</p>
                </div>
                <Link href={`/dashboard/patients/${c.patientId}`} className="text-sm font-medium underline-offset-4 hover:underline">Open this patient</Link>
              </li>
            ))}
          </ul>
          <Button type="button" variant="outline" disabled={saving} onClick={() => body && submit({ ...body, confirmNotDuplicate: true })}>
            This is a different person: create anyway
          </Button>
        </section>
      )}

      <form onSubmit={onSubmit} className="space-y-6 rounded-2xl border bg-card p-6 shadow-sm">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="First name" htmlFor="firstName"><Input id="firstName" name="firstName" autoComplete="off" /></Field>
          <Field label="Last name" htmlFor="lastName"><Input id="lastName" name="lastName" autoComplete="off" /></Field>
          <Field label="Preferred name" htmlFor="preferredName" hint="Optional"><Input id="preferredName" name="preferredName" autoComplete="off" /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date of birth" htmlFor="dateOfBirth" hint="Helps avoid duplicate records"><Input id="dateOfBirth" name="dateOfBirth" type="date" /></Field>
          <Field label="Status" htmlFor="status">
            <select id="status" name="status" defaultValue="active" className={inputClass}>
              <option value="active">Active patient</option>
              <option value="enquiry">Enquiry (not yet a patient)</option>
            </select>
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Mobile" htmlFor="mobile"><Input id="mobile" name="mobile" type="tel" placeholder="07912 345678" /></Field>
          <Field label="Other phone" htmlFor="phone"><Input id="phone" name="phone" type="tel" /></Field>
          <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" /></Field>
        </div>
        <p className="text-xs text-muted-foreground">Adding contact details does not give permission to send marketing. Record consent on the patient&apos;s profile once they have agreed.</p>
        <FormError message={error} />
        <Button type="submit" disabled={saving}>{saving ? "Checking…" : "Add patient"}</Button>
      </form>
    </div>
  );
}
