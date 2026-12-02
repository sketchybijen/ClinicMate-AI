"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api } from "@/components/patients/api";
import { FormError } from "@/components/patients/shared";
import { StatusPill } from "./appointment-detail-dialog";
import { formatWhen, type Appointment } from "./time";

import { APPOINTMENT_TYPE_LABELS, type AppointmentType } from "@/lib/validation/appointments";

/** Stored value -> label, falling back to the raw value for anything legacy. */
const typeLabel = (t: string) => APPOINTMENT_TYPE_LABELS[t as AppointmentType] ?? t;


const DAY = 86400000;

export function PatientAppointmentsCard({ patientId }: { patientId: string }) {
  const [items, setItems] = useState<Appointment[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const now = Date.now();
    const from = new Date(now - 60 * DAY).toISOString();
    const to = new Date(now + 60 * DAY).toISOString();
    api<Appointment[]>("GET", `/api/appointments?patientId=${patientId}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).then((res) => {
      if (!live) return;
      if (res.ok) setItems((res.data ?? []).sort((a, b) => b.startsAt.localeCompare(a.startsAt))); else setError(res.message);
    });
    return () => { live = false; };
  }, [patientId]);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">Appointments</CardTitle>
        <Link href="/dashboard/calendar" className="text-sm underline underline-offset-4">Open calendar</Link>
      </CardHeader>
      <CardContent>
        <FormError message={error} />
        {!items && !error && <p role="status" className="text-sm text-muted-foreground">Loading appointments...</p>}
        {items && items.length === 0 && <p className="text-sm text-muted-foreground">No appointments in the last or next 60 days.</p>}
        <ul className="divide-y">
          {items?.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div>
                <p className="font-medium">{formatWhen(a.startsAt)} <span className="font-normal text-muted-foreground">(UK time)</span></p>
                <p className="text-muted-foreground">{typeLabel(a.appointmentType)}</p>
              </div>
              <StatusPill status={a.status} />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
