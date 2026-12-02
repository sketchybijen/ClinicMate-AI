"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, errorText, inputClass } from "@/components/patients/api";
import { FormError } from "@/components/patients/shared";
import { WEEKDAYS, WEEKDAY_LABELS, type Weekday } from "@/lib/validation/appointments";

export interface WorkingHoursEntry {
  locationId: string;
  weekday: Weekday;
  startsAt: string;
  endsAt: string;
}
interface LocationOption { id: string; name: string }

const DEFAULT_SHIFT = { startsAt: "09:00", endsAt: "17:00" };
const weekdayOrder = (d: string) => WEEKDAYS.indexOf(d as Weekday);
const sortEntries = (list: WorkingHoursEntry[]) =>
  [...list].sort((a, b) => weekdayOrder(a.weekday) - weekdayOrder(b.weekday) || a.startsAt.localeCompare(b.startsAt));

/**
 * A practitioner's repeating weekly pattern, per location.
 *
 * A weekly pattern only: no breaks, no dated exceptions, no effective dates. Those were left out
 * on purpose (backlog 12.14) and the schema takes them additively when their shape is agreed, so
 * nothing here has to be rewritten.
 *
 * Hours can only be set at a location the practitioner is linked to, which is why the location
 * list comes from the links rather than from every location in the practice.
 */
export function WorkingHoursEditor({ practitionerId, locations }: { practitionerId: string; locations: LocationOption[] }) {
  const [entries, setEntries] = useState<WorkingHoursEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<WorkingHoursEntry[]>("GET", `/api/practitioners/${practitionerId}/working-hours`).then((res) => {
      if (!live) return;
      if (res.ok) setEntries(sortEntries(res.data ?? []));
      else setError(errorText(res));
    });
    return () => { live = false; };
  }, [practitionerId]);

  function change(index: number, patch: Partial<WorkingHoursEntry>) {
    setEntries((list) => (list ?? []).map((e, i) => (i === index ? { ...e, ...patch } : e)));
    setDirty(true);
  }

  function add() {
    if (locations.length === 0) return;
    setEntries((list) => [...(list ?? []), { locationId: locations[0].id, weekday: "mon", ...DEFAULT_SHIFT }]);
    setDirty(true);
  }

  async function save() {
    const list = entries ?? [];
    const bad = list.find((e) => e.endsAt <= e.startsAt);
    if (bad) {
      setError(`${WEEKDAY_LABELS[bad.weekday]}: the end must be after the start.`);
      return;
    }
    setBusy(true);
    setError(null);
    const res = await api<WorkingHoursEntry[]>("PUT", `/api/practitioners/${practitionerId}/working-hours`, list);
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    setEntries(sortEntries(res.data ?? []));
    setDirty(false);
    toast.success("Working hours saved");
  }

  if (locations.length === 0) {
    return <p className="text-xs text-muted-foreground">Choose where this person works before setting their hours.</p>;
  }
  if (entries === null) {
    return <p className="text-xs text-muted-foreground">Loading working hours…</p>;
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Working hours</p>
      {entries.length === 0 && (
        <p className="text-xs text-muted-foreground">No hours set. This does not stop anyone booking with them.</p>
      )}
      <ul className="space-y-2">
        {entries.map((e, i) => (
          <li key={`${e.locationId}-${e.weekday}-${e.startsAt}-${i}`} className="flex flex-wrap items-end gap-2">
            <label className="sr-only" htmlFor={`wh-day-${practitionerId}-${i}`}>Day</label>
            <select
              id={`wh-day-${practitionerId}-${i}`}
              className={`${inputClass} w-auto min-w-28`}
              value={e.weekday}
              onChange={(ev) => change(i, { weekday: ev.target.value as Weekday })}
            >
              {WEEKDAYS.map((d) => <option key={d} value={d}>{WEEKDAY_LABELS[d]}</option>)}
            </select>

            <label className="sr-only" htmlFor={`wh-loc-${practitionerId}-${i}`}>Location</label>
            <select
              id={`wh-loc-${practitionerId}-${i}`}
              className={`${inputClass} w-auto min-w-32`}
              value={e.locationId}
              onChange={(ev) => change(i, { locationId: ev.target.value })}
            >
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>

            <label className="sr-only" htmlFor={`wh-from-${practitionerId}-${i}`}>Start time</label>
            <input
              id={`wh-from-${practitionerId}-${i}`}
              type="time"
              step={300}
              className={`${inputClass} w-auto`}
              value={e.startsAt}
              onChange={(ev) => change(i, { startsAt: ev.target.value })}
            />
            <span className="pb-1.5 text-xs text-muted-foreground">to</span>
            <label className="sr-only" htmlFor={`wh-to-${practitionerId}-${i}`}>End time</label>
            <input
              id={`wh-to-${practitionerId}-${i}`}
              type="time"
              step={300}
              className={`${inputClass} w-auto`}
              value={e.endsAt}
              onChange={(ev) => change(i, { endsAt: ev.target.value })}
            />

            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Remove ${WEEKDAY_LABELS[e.weekday]} ${e.startsAt} to ${e.endsAt}`}
              onClick={() => { setEntries((list) => (list ?? []).filter((_, j) => j !== i)); setDirty(true); }}
            >
              <Trash2 className="size-4" />
            </Button>
          </li>
        ))}
      </ul>
      <FormError message={error} />
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="outline" onClick={add}>Add a shift</Button>
        <Button type="button" size="sm" disabled={busy || !dirty} onClick={() => void save()}>
          {busy ? "Saving…" : "Save hours"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        A repeating weekly pattern. Breaks, holidays and one-off changes are not recorded yet, and
        these hours do not yet stop an appointment being booked outside them.
      </p>
    </div>
  );
}
