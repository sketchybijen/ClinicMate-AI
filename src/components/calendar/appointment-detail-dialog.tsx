"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorText, inputClass, textareaClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { STATUS_LABELS, durationMinutes, formatWhen, ukDateKey, ukTime, ukToIso, type Appointment, type Location, type Practitioner } from "./time";

import { APPOINTMENT_TYPE_LABELS, type AppointmentType } from "@/lib/validation/appointments";

/** Stored value -> label, falling back to the raw value for anything legacy. */
const typeLabel = (t: string) => APPOINTMENT_TYPE_LABELS[t as AppointmentType] ?? t;


export function StatusPill({ status }: { status: Appointment["status"] }) {
  const variant = status === "cancelled" || status === "no_show" ? "destructive" : status === "scheduled" ? "secondary" : "default";
  return <Badge variant={variant}>{STATUS_LABELS[status]}</Badge>;
}

function Body({ appt, locations, practitioners, canManage, onChanged, onClose }: {
  appt: Appointment; locations: Location[]; practitioners: Practitioner[]; canManage: boolean; onChanged: () => void; onClose: () => void;
}) {
  const [mode, setMode] = useState<"view" | "cancel" | "reschedule">("view");
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(ukDateKey(appt.startsAt));
  const [time, setTime] = useState(ukTime(appt.startsAt));
  const [practitionerId, setPractitionerId] = useState(appt.practitionerId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const practitioner = practitioners.find((p) => p.id === appt.practitionerId);
  const location = locations.find((l) => l.id === appt.locationId);
  const open = appt.status === "scheduled" || appt.status === "confirmed";

  async function patch(body: Record<string, unknown>, success: string) {
    setBusy(true); setError(null);
    const res = await api("PATCH", `/api/appointments/${appt.id}`, body);
    setBusy(false);
    if (!res.ok) { setError(res.code === "double_booked" ? res.message : errorText(res)); return; }
    toast.success(success);
    onChanged();
    onClose();
  }

  function reschedule(e: React.FormEvent) {
    e.preventDefault();
    if (!date || !time) { setError("Enter a date and start time."); return; }
    const startsAt = ukToIso(date, time);
    void patch({ startsAt, endsAt: new Date(Date.parse(startsAt) + durationMinutes(appt) * 60000).toISOString(), practitionerId: practitionerId || null }, "Appointment rescheduled");
  }

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-[7rem_1fr] gap-y-2 text-sm">
        <dt className="text-muted-foreground">Patient</dt>
        <dd><Link href={`/dashboard/patients/${appt.patientId}`} className="underline underline-offset-4">{appt.patientName}</Link></dd>
        <dt className="text-muted-foreground">Status</dt><dd><StatusPill status={appt.status} /></dd>
        <dt className="text-muted-foreground">When (UK)</dt><dd>{formatWhen(appt.startsAt)} to {ukTime(appt.endsAt)} ({durationMinutes(appt)} min)</dd>
        <dt className="text-muted-foreground">Type</dt><dd>{typeLabel(appt.appointmentType)}</dd>
        <dt className="text-muted-foreground">Practitioner</dt><dd>{practitioner?.displayName ?? "Not assigned"}</dd>
        <dt className="text-muted-foreground">Location</dt><dd>{location?.name ?? "Unknown"}</dd>
        {appt.notes && <><dt className="text-muted-foreground">Notes</dt><dd className="whitespace-pre-wrap">{appt.notes}</dd></>}
        {appt.cancelReason && <><dt className="text-muted-foreground">Reason</dt><dd>{appt.cancelReason}</dd></>}
      </dl>

      {mode === "view" && canManage && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {appt.status === "scheduled" && <Button size="sm" disabled={busy} onClick={() => patch({ status: "confirmed" }, "Appointment confirmed")}>Confirm</Button>}
            {open && <Button size="sm" variant="outline" disabled={busy} onClick={() => patch({ status: "completed" }, "Marked as completed")}>Complete</Button>}
            {open && <Button size="sm" variant="outline" disabled={busy} onClick={() => patch({ status: "no_show" }, "Marked as no-show")}>No-show</Button>}
            {open && <Button size="sm" variant="outline" disabled={busy} onClick={() => setMode("reschedule")}>Reschedule</Button>}
            {open && <Button size="sm" variant="destructive" disabled={busy} onClick={() => setMode("cancel")}>Cancel appointment</Button>}
          </div>
          <p className="text-xs text-muted-foreground">Cancelling or marking a no-show creates a follow-up task for your team. Rescheduling re-plans the patient&apos;s reminder. Appointments are never deleted.</p>
        </div>
      )}
      {mode === "view" && !canManage && <p className="text-sm text-muted-foreground">You can view the diary. Booking changes are made by reception, managers or owners.</p>}

      {mode === "cancel" && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void patch({ status: "cancelled", cancelReason: reason.trim() || null }, "Appointment cancelled"); }}>
          <Field label="Reason (optional)" htmlFor="cancel-reason"><textarea id="cancel-reason" className={textareaClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Administrative reason only - no clinical details" maxLength={500} /></Field>
          <p className="text-xs text-muted-foreground">A follow-up task will be created for your team.</p>
          <FormError message={error} />
          <div className="flex gap-2">
            <Button type="submit" variant="destructive" size="sm" disabled={busy}>Cancel appointment</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => { setMode("view"); setError(null); }}>Keep appointment</Button>
          </div>
        </form>
      )}

      {mode === "reschedule" && (
        <form className="space-y-3" onSubmit={reschedule}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="New date (UK)" htmlFor="resched-date"><Input id="resched-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Start time (UK)" htmlFor="resched-time"><Input id="resched-time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label="Practitioner" htmlFor="resched-pract">
              <select id="resched-pract" className={inputClass} value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
                <option value="">Not assigned</option>
                {practitioners.filter((p) => p.isActive || p.id === appt.practitionerId).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
              </select>
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">The length stays {durationMinutes(appt)} minutes. The reminder is re-planned for the new time.</p>
          <FormError message={error} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>Save new time</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => { setMode("view"); setError(null); }}>Back</Button>
          </div>
        </form>
      )}
      {mode === "view" && <FormError message={error} />}
    </div>
  );
}

export function AppointmentDetailDialog({ appt, onClose, ...rest }: {
  appt: Appointment | null; locations: Location[]; practitioners: Practitioner[]; canManage: boolean; onChanged: () => void; onClose: () => void;
}) {
  return (
    <Dialog open={appt !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Appointment</DialogTitle>
          <DialogDescription>Details and actions. All times are UK time.</DialogDescription>
        </DialogHeader>
        {appt && <Body key={appt.id + appt.startsAt + appt.status} appt={appt} onClose={onClose} {...rest} />}
      </DialogContent>
    </Dialog>
  );
}
