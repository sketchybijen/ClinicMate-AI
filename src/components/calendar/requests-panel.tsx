"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, errorText } from "@/components/patients/api";
import { FormError } from "@/components/patients/shared";
import { formatDay, type BookingRequest } from "./time";

export function RequestsPanel({ requests, canManage, onBook, onChanged }: {
  requests: BookingRequest[] | null; canManage: boolean; onBook: (r: BookingRequest) => void; onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const pending = (requests ?? []).filter((r) => r.status.toUpperCase() === "PENDING" || r.status.toUpperCase() === "CONTACTED");

  async function setStatus(id: string, status: "CONTACTED" | "DECLINED", ok: string) {
    setBusyId(id); setError(null);
    const res = await api("PATCH", `/api/appointment-requests/${id}`, { status });
    setBusyId(null);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success(ok);
    onChanged();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Booking requests{requests ? ` (${pending.length})` : ""}</CardTitle>
        <CardDescription>The assistant never books appointments; a person confirms each request.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <FormError message={error} />
        {!requests && <p role="status" className="text-sm text-muted-foreground">Loading requests...</p>}
        {requests && pending.length === 0 && <p className="text-sm text-muted-foreground">No requests waiting.</p>}
        <ul className="space-y-3">
          {pending.map((r) => (
            <li key={r.id} className="rounded-lg border p-3 text-sm">
              <p className="font-medium">{r.patientName ?? "Unknown patient"}{r.status.toUpperCase() === "CONTACTED" ? " (contacted)" : ""}</p>
              <p className="text-muted-foreground">
                {r.service ?? "No service given"}
                {r.preferredDate ? ` · prefers ${formatDay(r.preferredDate)}` : ""}{r.preferredTime ? ` ${r.preferredTime}` : ""}
              </p>
              {r.notes && <p className="mt-1">{r.notes}</p>}
              {canManage && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" disabled={!r.patientId || busyId === r.id} onClick={() => onBook(r)}>Book</Button>
                  {r.status.toUpperCase() !== "CONTACTED" && <Button size="sm" variant="outline" disabled={busyId === r.id} onClick={() => setStatus(r.id, "CONTACTED", "Marked as contacted")}>Mark contacted</Button>}
                  <Button size="sm" variant="outline" disabled={busyId === r.id} onClick={() => setStatus(r.id, "DECLINED", "Request declined")}>Decline</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
