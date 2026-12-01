"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorText, inputClass, textareaClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { addDays, todayKey, ukToIso, addMinutesToTime, type Location, type Practitioner } from "./time";

export interface NewAppointmentPrefill {
  date?: string; time?: string; patient?: { id: string; name: string } | null; requestId?: string | null; appointmentType?: string; practitionerId?: string | null;
}
const LENGTHS = [15, 30, 45, 60, 90];
interface PatientHit { id: string; displayName: string; dateOfBirth: string | null }

function PatientPicker({ value, onChange }: { value: { id: string; name: string } | null; onChange: (p: { id: string; name: string } | null) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PatientHit[]>([]);
  const [searching, setSearching] = useState(false);
  const term = q.trim();

  useEffect(() => {
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(async () => {
      setSearching(true);
      const res = await api<PatientHit[]>("GET", `/api/patients?q=${encodeURIComponent(term)}&limit=8`);
      if (!live) return;
      setSearching(false);
      setHits(res.ok ? res.data ?? [] : []);
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [term]);

  if (value) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-sm">
        <span>{value.name}</span>
        <Button type="button" size="xs" variant="ghost" onClick={() => onChange(null)}>Change patient</Button>
      </div>
    );
  }
  const shown = term.length >= 2 ? hits : [];
  return (
    <div className="space-y-1.5">
      <Input id="appt-patient" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type at least 2 letters of a name" autoComplete="off" />
      <div aria-live="polite" className="text-xs text-muted-foreground">
        {searching ? "Searching..." : term.length >= 2 && shown.length === 0 ? "No patients found." : ""}
      </div>
      {shown.length > 0 && (
        <ul className="max-h-40 divide-y overflow-auto rounded-lg border text-sm">
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" className="w-full px-2.5 py-1.5 text-left hover:bg-muted focus-visible:bg-muted" onClick={() => onChange({ id: p.id, name: p.displayName })}>
                {p.displayName}{p.dateOfBirth ? <span className="text-muted-foreground"> · born {p.dateOfBirth}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Form({ locations, practitioners, defaultLocationId, prefill, onSaved, onClose }: {
  locations: Location[]; practitioners: Practitioner[]; defaultLocationId: string; prefill: NewAppointmentPrefill; onSaved: () => void; onClose: () => void;
}) {
  const [patient, setPatient] = useState(prefill.patient ?? null);
  const [locationId, setLocationId] = useState(defaultLocationId);
  const [practitionerId, setPractitionerId] = useState(prefill.practitionerId ?? "");
  const [type, setType] = useState(prefill.appointmentType ?? "");
  const [date, setDate] = useState(prefill.date ?? todayKey());
  const [time, setTime] = useState(prefill.time ?? "09:00");
  const [length, setLength] = useState(30);
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!patient) { setError("Choose a patient."); return; }
    if (!locationId) { setError("Choose a location."); return; }
    if (!type.trim()) { setError("Enter the appointment type, for example Check-up."); return; }
    if (!date || !time) { setError("Enter a date and start time."); return; }
    setBusy(true); setError(null);
    const startsAt = ukToIso(date, time);
    const res = await api("POST", "/api/appointments", {
      patientId: patient.id, locationId, practitionerId: practitionerId || null, appointmentType: type.trim(),
      startsAt, endsAt: new Date(Date.parse(startsAt) + length * 60000).toISOString(),
      notes: notes.trim() || null, requestId: prefill.requestId ?? null,
    });
    setBusy(false);
    if (!res.ok) { setError(res.code === "double_booked" ? res.message : errorText(res)); return; }
    toast.success("Appointment booked");
    onSaved();
    onClose();
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="Patient" htmlFor="appt-patient"><PatientPicker value={patient} onChange={setPatient} /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Location" htmlFor="appt-location">
          <select id="appt-location" className={inputClass} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
        <Field label="Practitioner (optional)" htmlFor="appt-practitioner">
          <select id="appt-practitioner" className={inputClass} value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
            <option value="">Not assigned</option>
            {practitioners.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
          </select>
        </Field>
      </div>
      <Field label="Appointment type" htmlFor="appt-type"><Input id="appt-type" value={type} onChange={(e) => setType(e.target.value)} placeholder="e.g. Check-up, Hygiene visit" maxLength={80} /></Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date (UK)" htmlFor="appt-date"><Input id="appt-date" type="date" value={date} min={addDays(todayKey(), -365)} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Start time (UK)" htmlFor="appt-time"><Input id="appt-time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} /></Field>
        <Field label="Length" htmlFor="appt-length">
          <select id="appt-length" className={inputClass} value={length} onChange={(e) => setLength(Number(e.target.value))}>
            {LENGTHS.map((n) => <option key={n} value={n}>{n} minutes</option>)}
          </select>
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Ends at {addMinutesToTime(time || "00:00", length)} UK time. Times are always UK time.</p>
      <Field label="Notes" htmlFor="appt-notes">
        <textarea id="appt-notes" className={textareaClass} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Administrative notes only - no clinical details" maxLength={1000} />
      </Field>
      <FormError message={error} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Close</Button>
        <Button type="submit" disabled={busy}>{busy ? "Booking..." : "Book appointment"}</Button>
      </DialogFooter>
    </form>
  );
}

export function NewAppointmentDialog({ open, onOpenChange, locations, practitioners, defaultLocationId, prefill, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; locations: Location[]; practitioners: Practitioner[]; defaultLocationId: string; prefill: NewAppointmentPrefill; onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New appointment</DialogTitle>
          <DialogDescription>{prefill.requestId ? "Booking from a patient request. Saving confirms the request." : "Book a patient into the diary."}</DialogDescription>
        </DialogHeader>
        {open && <Form key={`${prefill.date}-${prefill.time}-${prefill.requestId}-${prefill.patient?.id}`} locations={locations} practitioners={practitioners} defaultLocationId={defaultLocationId} prefill={prefill} onSaved={onSaved} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}
