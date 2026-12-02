"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PatientCombobox, type PatientOption } from "@/components/patients/patient-combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, inputClass, textareaClass } from "@/components/patients/api";
import { Field } from "@/components/patients/shared";
import { ErrorSummary, useFormErrors, type FieldMetaMap } from "@/components/patients/form-errors";
import { APPOINTMENT_TYPES, APPOINTMENT_TYPE_LABELS } from "@/lib/validation/appointments";
import { isUntouchedTemplate } from "@/lib/appointments/notes-template";
import { addDays, todayKey, ukToIso, addMinutesToTime, type Location, type Practitioner } from "./time";

/**
 * API field path -> the label and control id, so a rejected field can be named and focused.
 * Declaration order is the order the error summary lists problems in, so keep it matching the form.
 */
const FIELDS: FieldMetaMap = {
  patientId: { label: "Patient", id: "appt-patient" },
  locationId: { label: "Location", id: "appt-location" },
  practitionerId: { label: "Practitioner", id: "appt-practitioner" },
  appointmentType: { label: "Appointment type", id: "appt-type" },
  startsAt: { label: "Date and start time", id: "appt-date" },
  endsAt: { label: "Length", id: "appt-length" },
  notes: { label: "Notes", id: "appt-notes" },
};

export interface NewAppointmentPrefill {
  date?: string; time?: string; patient?: PatientOption | null; requestId?: string | null; appointmentType?: string; practitionerId?: string | null;
}
const LENGTHS = [15, 30, 45, 60, 90];

/** " — Elm Street, Oak Lane", or nothing when we do not know where they work. */
function practitionerWhere(p: Practitioner, locations: Location[]): string {
  const names = locations.filter((l) => p.locationIds.includes(l.id)).map((l) => l.name);
  return names.length > 0 ? ` — ${names.join(", ")}` : "";
}
function Form({ locations, practitioners, defaultLocationId, prefill, notesTemplate, onSaved, onClose }: {
  locations: Location[]; practitioners: Practitioner[]; defaultLocationId: string; prefill: NewAppointmentPrefill; notesTemplate: string; onSaved: () => void; onClose: () => void;
}) {
  const [patient, setPatient] = useState(prefill.patient ?? null);
  const [locationId, setLocationId] = useState(defaultLocationId);
  const [practitionerId, setPractitionerId] = useState(prefill.practitionerId ?? "");
  const [type, setType] = useState<string>(prefill.appointmentType ?? "check_up");
  const [date, setDate] = useState(prefill.date ?? todayKey());
  const [time, setTime] = useState(prefill.time ?? "09:00");
  const [length, setLength] = useState(30);
  const [notes, setNotes] = useState(notesTemplate);
  const [busy, setBusy] = useState(false);
  const { errors, errorFor, failFromApi, failWith, failSummary, clear, clearField } = useFormErrors(FIELDS);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const missing: Record<string, string> = {};
    if (!patient) missing.patientId = "Choose a patient.";
    if (!locationId) missing.locationId = "Choose a location.";
    if (!type) missing.appointmentType = "Choose an appointment type.";
    if (!date || !time) missing.startsAt = "Enter a date and start time.";
    if (Object.keys(missing).length > 0) { failWith(missing); return; }
    setBusy(true); clear();
    const startsAt = ukToIso(date, time);
    const res = await api("POST", "/api/appointments", {
      patientId: patient!.id, locationId, practitionerId: practitionerId || null, appointmentType: type.trim(),
      startsAt, endsAt: new Date(Date.parse(startsAt) + length * 60000).toISOString(),
      // An untouched template is not a note: saving it would fill the diary with empty prompts.
      notes: isUntouchedTemplate(notes, notesTemplate) ? null : notes.trim() || null,
      requestId: prefill.requestId ?? null,
    });
    setBusy(false);
    if (!res.ok) {
      // A clash is about the slot as a whole, not one field, so it stays in the summary.
      if (res.code === "double_booked") failSummary(res.message);
      else failFromApi(res);
      return;
    }
    toast.success("Appointment booked");
    onSaved();
    onClose();
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <ErrorSummary errors={errors} meta={FIELDS} />
      <Field label="Patient" htmlFor="appt-patient" required error={errorFor("patientId")}>
        <PatientCombobox
          id="appt-patient"
          value={patient}
          required
          invalid={Boolean(errorFor("patientId"))}
          describedBy={errorFor("patientId") ? "appt-patient-error" : undefined}
          onChange={(p) => { setPatient(p); clearField("patientId"); }}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Location" htmlFor="appt-location" required error={errorFor("locationId")}>
          <select id="appt-location" className={inputClass} value={locationId} onChange={(e) => { setLocationId(e.target.value); clearField("locationId"); }}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
        {/*
          * Every practitioner is listed, with where they work, rather than filtering the list to the
          * chosen location (backlog 9.2). Working at a location does not mean being free at it, so
          * filtering here would imply an availability we have not checked.
          */}
        <Field
          label="Practitioner (optional)"
          htmlFor="appt-practitioner"
          error={errorFor("practitionerId")}
          hint="Shows where each person works. Check the diary for whether they are free."
        >
          <select id="appt-practitioner" className={inputClass} value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
            <option value="">Not assigned</option>
            {practitioners.filter((p) => p.isActive).map((p) => (
              <option key={p.id} value={p.id}>{p.displayName}{practitionerWhere(p, locations)}</option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Appointment type" htmlFor="appt-type" required error={errorFor("appointmentType")}>
        <select id="appt-type" className={inputClass} value={type} onChange={(e) => { setType(e.target.value); clearField("appointmentType"); }}>
          {APPOINTMENT_TYPES.map((t) => <option key={t} value={t}>{APPOINTMENT_TYPE_LABELS[t]}</option>)}
        </select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Date (UK)" htmlFor="appt-date" required error={errorFor("startsAt")}><Input id="appt-date" type="date" value={date} min={addDays(todayKey(), -365)} onChange={(e) => { setDate(e.target.value); clearField("startsAt"); }} /></Field>
        <Field label="Start time (UK)" htmlFor="appt-time" required><Input id="appt-time" type="time" step={300} value={time} onChange={(e) => { setTime(e.target.value); clearField("startsAt"); }} /></Field>
        <Field label="Length" htmlFor="appt-length" required error={errorFor("endsAt")}>
          <select id="appt-length" className={inputClass} value={length} onChange={(e) => setLength(Number(e.target.value))}>
            {LENGTHS.map((n) => <option key={n} value={n}>{n} minutes</option>)}
          </select>
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">Ends at {addMinutesToTime(time || "00:00", length)} UK time. Times are always UK time.</p>
      <Field label="Notes" htmlFor="appt-notes" error={errorFor("notes")}>
        <textarea id="appt-notes" className={textareaClass} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Administrative notes only - no clinical details" maxLength={1000} />
      </Field>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Close</Button>
        <Button type="submit" disabled={busy}>{busy ? "Booking..." : "Book appointment"}</Button>
      </DialogFooter>
    </form>
  );
}

export function NewAppointmentDialog({ open, onOpenChange, locations, practitioners, defaultLocationId, prefill, notesTemplate, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; locations: Location[]; practitioners: Practitioner[]; defaultLocationId: string; prefill: NewAppointmentPrefill; notesTemplate: string; onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New appointment</DialogTitle>
          <DialogDescription>{prefill.requestId ? "Booking from a patient request. Saving confirms the request." : "Book a patient into the diary."}</DialogDescription>
        </DialogHeader>
        {open && <Form key={`${prefill.date}-${prefill.time}-${prefill.requestId}-${prefill.patient?.id}`} locations={locations} practitioners={practitioners} defaultLocationId={defaultLocationId} prefill={prefill} notesTemplate={notesTemplate} onSaved={onSaved} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}
