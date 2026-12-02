"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, inputClass } from "@/components/patients/api";
import { FormError } from "@/components/patients/shared";
import { cn } from "@/lib/utils";
import { AppointmentDetailDialog, StatusPill } from "./appointment-detail-dialog";
import { NewAppointmentDialog, type NewAppointmentPrefill } from "./new-appointment-dialog";
import { RequestsPanel } from "./requests-panel";
import {
  STATUS_LABELS, addDays, formatDay, mondayOf, todayKey, ukDateKey, ukMinutes, ukTime, ukToIso,
  type Appointment, type BookingRequest, type Location, type Practitioner,
} from "./time";

import { APPOINTMENT_TYPE_LABELS, type AppointmentType } from "@/lib/validation/appointments";

/** Stored value -> label, falling back to the raw value for anything legacy. */
const typeLabel = (t: string) => APPOINTMENT_TYPE_LABELS[t as AppointmentType] ?? t;

/**
 * A patient request carries free text ("teeth cleaning"), which is not one of the stored
 * appointment types, so it may only prefill the select when it happens to match one exactly.
 */
const isAppointmentType = (v: string | null | undefined): v is AppointmentType =>
  typeof v === "string" && v in APPOINTMENT_TYPE_LABELS;


const START_HOUR = 7;
const END_HOUR = 20;
const HOUR_PX = 48;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);
/** Shown when no practitioner is assigned; a desaturated slate that reads as "nobody yet". */
const NO_PRACTITIONER_COLOUR = "#5B6E70";
const hh = (n: number) => `${String(n).padStart(2, "0")}:00`;

/** Place overlapping appointments side by side in lanes. */
function layout(items: Appointment[]) {
  const sorted = [...items].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const out: { appt: Appointment; lane: number; lanes: number }[] = [];
  let cluster: typeof out = [];
  let clusterEnd = 0;
  const flush = () => { const n = Math.max(1, ...cluster.map((c) => c.lane + 1)); cluster.forEach((c) => { c.lanes = n; }); out.push(...cluster); cluster = []; };
  for (const appt of sorted) {
    const s = Date.parse(appt.startsAt);
    if (cluster.length && s >= clusterEnd) flush();
    const taken = new Set(cluster.filter((c) => Date.parse(c.appt.endsAt) > s).map((c) => c.lane));
    let lane = 0;
    while (taken.has(lane)) lane++;
    cluster.push({ appt, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, Date.parse(appt.endsAt));
  }
  flush();
  return out;
}

export function CalendarView({ canManage, notesTemplate }: { canManage: boolean; notesTemplate: string }) {
  const [view, setView] = useState<"week" | "day">("week");
  const [anchor, setAnchor] = useState(todayKey);
  const [locations, setLocations] = useState<Location[]>([]);
  const [practitioners, setPractitioners] = useState<Practitioner[]>([]);
  const [locationId, setLocationId] = useState("");
  const [practitionerId, setPractitionerId] = useState("");
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [requests, setRequests] = useState<BookingRequest[] | null>(null);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<Appointment | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [prefill, setPrefill] = useState<NewAppointmentPrefill>({});

  const days = useMemo(() => {
    if (view === "day") return [anchor];
    const m = mondayOf(anchor);
    return Array.from({ length: 7 }, (_, i) => addDays(m, i));
  }, [view, anchor]);
  const first = days[0];
  const last = days[days.length - 1];

  const refreshRequests = useCallback(async () => {
    const res = await api<BookingRequest[]>("GET", "/api/appointment-requests");
    if (res.ok) setRequests(res.data ?? []); else setRequests([]);
  }, []);

  useEffect(() => {
    let live = true;
    Promise.all([api<Location[]>("GET", "/api/locations"), api<Practitioner[]>("GET", "/api/practitioners")]).then(([l, p]) => {
      if (!live) return;
      if (l.ok) {
        const active = (l.data ?? []).filter((x) => x.isActive);
        setLocations(active);
        setLocationId((active.find((x) => x.isPrimary) ?? active[0])?.id ?? "");
      } else setError(l.message);
      if (p.ok) setPractitioners(p.data ?? []);
    });
    api<BookingRequest[]>("GET", "/api/appointment-requests").then((r) => { if (live) setRequests(r.ok ? r.data ?? [] : []); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!locationId) return;
    let live = true;
    const from = ukToIso(first, "00:00");
    const to = ukToIso(addDays(last, 1), "00:00");
    api<Appointment[]>("GET", `/api/appointments?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&locationId=${locationId}`).then((res) => {
      if (!live) return;
      setLoading(false);
      if (res.ok) { setAppointments(res.data ?? []); setError(null); } else setError(res.message);
    });
    return () => { live = false; };
  }, [first, last, locationId, reload]);

  const visible = useMemo(() => appointments.filter((a) => !practitionerId || a.practitionerId === practitionerId), [appointments, practitionerId]);
  const byDay = useMemo(() => {
    const m = new Map<string, Appointment[]>();
    for (const a of visible) { const k = ukDateKey(a.startsAt); m.set(k, [...(m.get(k) ?? []), a]); }
    return m;
  }, [visible]);
  const colourOf = (a: Appointment) => practitioners.find((p) => p.id === a.practitionerId)?.colour ?? NO_PRACTITIONER_COLOUR;
  const nameOf = (a: Appointment) => practitioners.find((p) => p.id === a.practitionerId)?.displayName ?? "No practitioner";

  function step(dir: -1 | 1) { setLoading(true); setAnchor((a) => addDays(a, dir * (view === "week" ? 7 : 1))); }
  function openNew(p: NewAppointmentPrefill = {}) { setPrefill({ practitionerId: practitionerId || null, ...p }); setNewOpen(true); }
  const refresh = () => { setReload((n) => n + 1); void refreshRequests(); };

  function bookRequest(r: BookingRequest) {
    openNew({
      patient: r.patientId ? { id: r.patientId, displayName: r.patientName ?? "Patient" } : null, requestId: r.id,
      date: r.preferredDate ?? undefined, time: r.preferredTime && /^\d{2}:\d{2}/.test(r.preferredTime) ? r.preferredTime.slice(0, 5) : undefined,
      appointmentType: isAppointmentType(r.service) ? r.service : undefined,
    });
  }

  const rangeLabel = view === "day" ? formatDay(first, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : `${formatDay(first, { day: "numeric", month: "short" })} to ${formatDay(last, { day: "numeric", month: "short", year: "numeric" })}`;
  const today = todayKey();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-1" role="group" aria-label="Change date range">
          <Button size="icon" variant="outline" aria-label={view === "week" ? "Previous week" : "Previous day"} onClick={() => step(-1)}><ChevronLeft /></Button>
          <Button variant="outline" onClick={() => { setLoading(true); setAnchor(todayKey()); }}>Today</Button>
          <Button size="icon" variant="outline" aria-label={view === "week" ? "Next week" : "Next day"} onClick={() => step(1)}><ChevronRight /></Button>
        </div>
        <p className="min-w-40 text-sm font-medium" aria-live="polite">{rangeLabel}</p>
        <div className="inline-flex rounded-lg border" role="group" aria-label="View">
          {(["week", "day"] as const).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => { setLoading(true); setView(v); }}
              className={cn("px-3 py-1.5 text-sm first:rounded-l-lg last:rounded-r-lg", view === v ? "bg-primary text-primary-foreground" : "hover:bg-muted")}>
              {v === "week" ? "Week" : "Day"}
            </button>
          ))}
        </div>
        <div className="space-y-1">
          <label htmlFor="cal-location" className="block text-xs text-muted-foreground">Location</label>
          <select id="cal-location" className={cn(inputClass, "w-44")} value={locationId} onChange={(e) => { setLoading(true); setLocationId(e.target.value); }}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="cal-practitioner" className="block text-xs text-muted-foreground">Practitioner</label>
          <select id="cal-practitioner" className={cn(inputClass, "w-44")} value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
            <option value="">All practitioners</option>
            {practitioners.filter((p) => p.isActive || p.id === practitionerId).map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
          </select>
        </div>
        {canManage && <Button className="ml-auto" disabled={!locationId} onClick={() => openNew({ date: view === "day" ? anchor : today > last || today < first ? first : today })}><Plus /> New appointment</Button>}
      </div>

      <p className="text-sm text-muted-foreground">
        All times are UK time. Reminders are sent the day before at 6am UK time by email or WhatsApp (only to patients who may be contacted); otherwise a task is created for your team to phone them.
      </p>
      <FormError message={error} />
      {!loading && locations.length === 0 && !error && <p role="status" className="text-sm text-muted-foreground">Add a location in the Knowledge Centre before booking appointments.</p>}

      {practitioners.length > 0 && (
        <ul className="flex flex-wrap gap-3 text-xs" aria-label="Practitioner colours">
          {practitioners.filter((p) => p.isActive).map((p) => (
            <li key={p.id} className="flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-sm" style={{ backgroundColor: p.colour }} />{p.displayName}</li>
          ))}
        </ul>
      )}

      {/* Wide screens: time grid */}
      <div className="hidden overflow-x-auto rounded-xl border bg-card md:block" aria-busy={loading}>
        <div className="grid min-w-[44rem]" style={{ gridTemplateColumns: `3rem repeat(${days.length}, minmax(0, 1fr))` }}>
          <div className="border-b" />
          {days.map((d) => (
            <div key={d} className={cn("border-b border-l px-2 py-1.5 text-center text-xs font-medium", d === today && "bg-primary/10")}>
              {formatDay(d)}{d === today ? " (today)" : ""}
            </div>
          ))}
          <div className="relative" style={{ height: HOURS.length * HOUR_PX }}>
            {HOURS.map((h, i) => <span key={h} className="absolute right-1 -translate-y-1/2 text-[10px] text-muted-foreground" style={{ top: i * HOUR_PX, display: i === 0 ? "none" : undefined }}>{hh(h)}</span>)}
          </div>
          {days.map((d) => {
            const items = layout((byDay.get(d) ?? []));
            return (
              <div
                key={d}
                className={cn("relative border-l", canManage && "cursor-pointer")}
                style={{ height: HOURS.length * HOUR_PX, backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${HOUR_PX - 1}px, var(--border) ${HOUR_PX - 1}px, var(--border) ${HOUR_PX}px)` }}
                onClick={canManage ? (e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const mins = START_HOUR * 60 + Math.floor(((e.clientY - rect.top) / HOUR_PX) * 4) * 15;
                  openNew({ date: d, time: hh(Math.floor(mins / 60)).slice(0, 3) + String(mins % 60).padStart(2, "0") });
                } : undefined}
              >
                {items.map(({ appt, lane, lanes }) => {
                  const s = Math.max(ukMinutes(appt.startsAt), START_HOUR * 60);
                  const e = Math.min(ukMinutes(appt.endsAt) || END_HOUR * 60, END_HOUR * 60);
                  if (e <= s) return null;
                  const off = appt.status === "cancelled" || appt.status === "no_show";
                  return (
                    <button
                      key={appt.id}
                      type="button"
                      onClick={(ev) => { ev.stopPropagation(); setSelected(appt); }}
                      className={cn("absolute overflow-hidden rounded-md border-l-4 px-1.5 py-0.5 text-left text-[11px] leading-tight text-foreground focus-visible:ring-2 focus-visible:ring-ring", off && "opacity-70")}
                      style={{
                        top: ((s - START_HOUR * 60) / 60) * HOUR_PX, height: Math.max(((e - s) / 60) * HOUR_PX - 1, 16),
                        left: `${(lane / lanes) * 100}%`, width: `calc(${100 / lanes}% - 2px)`,
                        borderLeftColor: colourOf(appt), backgroundColor: `color-mix(in oklab, ${colourOf(appt)} 18%, var(--card))`,
                      }}
                      aria-label={`${ukTime(appt.startsAt)} ${appt.patientName}, ${typeLabel(appt.appointmentType)}, ${STATUS_LABELS[appt.status]}, ${nameOf(appt)}`}
                    >
                      <span className={cn("block font-medium", off && "line-through")}>{ukTime(appt.startsAt)} {appt.patientName}</span>
                      <span className="block truncate">{typeLabel(appt.appointmentType)} · {STATUS_LABELS[appt.status]}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      {/* Narrow screens: day list */}
      <div className="space-y-3 md:hidden">
        {days.map((d) => {
          const list = [...(byDay.get(d) ?? [])].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
          return (
            <section key={d} aria-label={formatDay(d)} className="rounded-xl border bg-card p-3">
              <h2 className={cn("text-sm font-semibold", d === today && "text-primary")}>{formatDay(d, { weekday: "long", day: "numeric", month: "short" })}{d === today ? " (today)" : ""}</h2>
              {list.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No appointments.</p> : (
                <ul className="mt-2 space-y-2">
                  {list.map((a) => (
                    <li key={a.id}>
                      <button type="button" onClick={() => setSelected(a)} className="flex w-full items-start gap-2 rounded-lg border border-l-4 p-2 text-left text-sm" style={{ borderLeftColor: colourOf(a) }}>
                        <span className="font-medium tabular-nums">{ukTime(a.startsAt)}</span>
                        <span className="min-w-0 flex-1">
                          <span className={cn("block", (a.status === "cancelled" || a.status === "no_show") && "line-through")}>{a.patientName}</span>
                          <span className="block text-xs text-muted-foreground">{typeLabel(a.appointmentType)} · {nameOf(a)}</span>
                        </span>
                        <StatusPill status={a.status} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      <RequestsPanel requests={requests} canManage={canManage} onBook={bookRequest} onChanged={refresh} />

      <AppointmentDetailDialog appt={selected} locations={locations} practitioners={practitioners} canManage={canManage} onChanged={refresh} onClose={() => setSelected(null)} />
      <NewAppointmentDialog open={newOpen} onOpenChange={setNewOpen} locations={locations} practitioners={practitioners} defaultLocationId={locationId} prefill={prefill} notesTemplate={notesTemplate} onSaved={refresh} />
    </div>
  );
}
