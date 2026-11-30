"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ReviewDto } from "@/lib/patients/dto";
import { api, errorText, formatDate, formatDateTime } from "./api";
import { FormError, SOURCE_LABELS, StatusBadge } from "./shared";

export function ReviewList({ reviews, canEdit }: { reviews: ReviewDto[]; canEdit: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function resolve(id: string, action: "link" | "create" | "dismiss", patientId?: string) {
    setBusy(id);
    setErrors((e) => ({ ...e, [id]: "" }));
    const res = await api("POST", `/api/patient-reviews/${id}/resolve`, { action, patientId });
    setBusy(null);
    if (!res.ok) { setErrors((e) => ({ ...e, [id]: errorText(res) })); return; }
    toast.success(action === "link" ? "Linked to the existing patient" : action === "create" ? "New patient created" : "Dismissed");
    router.refresh();
  }

  if (reviews.length === 0) {
    return <p className="rounded-xl border bg-card px-4 py-12 text-center text-sm text-muted-foreground">Nothing to review. When an import or sync finds someone who might already be a patient, it waits here for you to decide.</p>;
  }

  return (
    <div className="space-y-5">
      {reviews.map((r) => {
        const i = r.incoming;
        const name = [i.firstName, i.lastName].filter(Boolean).join(" ") || "Unnamed";
        return (
          <Card key={r.id}>
            <CardHeader>
              <CardTitle className="text-base">Is “{name}” already a patient?</CardTitle>
              <p className="text-xs text-muted-foreground">From {SOURCE_LABELS[r.source] ?? r.source} · {formatDateTime(r.createdAt)}</p>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="rounded-lg bg-muted/50 p-3 text-sm">
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Incoming record</p>
                <p>{name}{i.dateOfBirth ? ` · born ${formatDate(i.dateOfBirth)}` : ""}</p>
                <p className="text-muted-foreground">{[i.mobile, i.phone, i.email, i.externalId ? `${i.externalSystem ?? "record"} ${i.externalId}` : null].filter(Boolean).join(" · ") || "No contact details"}</p>
              </div>

              <ul className="space-y-2">
                {r.candidates.map((c) => (
                  <li key={c.patientId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-medium"><Link href={`/dashboard/patients/${c.patientId}`} className="underline-offset-4 hover:underline">{c.displayName}</Link> <StatusBadge status={c.status} /></p>
                      <p className="text-xs text-muted-foreground">Match strength {c.score}/100 · {c.reasons.join(", ") || "Similar details"}{c.dateOfBirth ? ` · born ${formatDate(c.dateOfBirth)}` : ""}</p>
                    </div>
                    {canEdit && <Button size="sm" disabled={busy === r.id} onClick={() => resolve(r.id, "link", c.patientId)}>Link to this patient</Button>}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">Linking only fills details the patient record is missing. It never overwrites what is already there; any differences are left as they are.</p>
              <FormError message={errors[r.id] || null} />
              {canEdit && (
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => resolve(r.id, "create")}>Create new patient</Button>
                  <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => resolve(r.id, "dismiss")}>Not a match (dismiss)</Button>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
