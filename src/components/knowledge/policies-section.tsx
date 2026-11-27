"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, errorText, type KnowledgeData } from "./api";
import { Field, FormErrors, textareaClass } from "./ui";

const FIELDS: { key: string; label: string; hint: string; max?: number }[] = [
  { key: "cancellationPolicy", label: "Cancellation policy", hint: "For example how much notice you need and any charge." },
  { key: "depositPolicy", label: "Deposit requirements", hint: "Whether a deposit is needed, how much and when it is taken." },
  { key: "lateArrivalPolicy", label: "Late arrival policy", hint: "What happens if a customer arrives late." },
  { key: "refundPolicy", label: "Refund policy", hint: "When refunds are or are not given. Customers who ask for a refund are always passed to your team." },
  { key: "paymentMethods", label: "Payment methods", hint: "For example cards, contactless, cash.", max: 1000 },
  { key: "appointmentPreparation", label: "Appointment preparation", hint: "What customers should do before they arrive." },
  { key: "bookingInstructions", label: "Booking instructions", hint: "Anything customers should know when requesting an appointment." },
];

/** Policies. Each is repeated to customers word for word, so write them as customers should read them. */
export function PoliciesSection({ policies, canEdit, refresh }: { policies: KnowledgeData["policies"]; canEdit: boolean; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { policies: Object.fromEntries(FIELDS.map((x) => [x.key, f.get(x.key)])) };
    setBusy(true); setError(null);
    const r = await api("PATCH", "/api/knowledge/business", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success("Saved as a draft. Publish to make it live.");
    refresh();
  }

  return (
    <Card id="policies">
      <CardHeader><CardTitle>Salon policies</CardTitle><CardDescription>Your AI receptionist repeats these word for word when customers ask.</CardDescription></CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-5">
          <fieldset disabled={!canEdit || busy} className="space-y-5">
            {FIELDS.map((x) => (
              <Field key={x.key} label={x.label} htmlFor={`p-${x.key}`} hint={x.hint}>
                <textarea id={`p-${x.key}`} name={x.key} className={textareaClass} defaultValue={policies[x.key] ?? ""} maxLength={x.max ?? 2000} />
              </Field>
            ))}
          </fieldset>
          <FormErrors message={error} />
          {canEdit ? <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button> : <p className="text-sm text-muted-foreground">Only the owner or an admin can edit this.</p>}
        </form>
      </CardContent>
    </Card>
  );
}
