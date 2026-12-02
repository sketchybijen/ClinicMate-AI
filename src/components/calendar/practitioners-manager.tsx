"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, errorText, inputClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { KIND_LABELS, type Practitioner } from "./time";
import { WorkingHoursEditor } from "./working-hours-editor";

/**
 * Per-practitioner diary colours. These are data, not theme tokens — they identify a person on the
 * calendar — but they are chosen to sit with the Modern Dental Calm palette while staying
 * distinguishable from each other. Each is dark enough for white text on an appointment block.
 */
const COLOURS = ["#167C80", "#3E6B8C", "#6B5B95", "#9C5A6B", "#A8622E", "#4C7A4A", "#2E5E62", "#7A5C8C"];

interface LocationOption { id: string; name: string; isActive: boolean }

/**
 * Which locations a practitioner works at. Many-to-many, so checkboxes rather than a select: a
 * dentist covering two sites is the normal case, not an exception.
 */
function LocationChecklist({ idPrefix, locations, selected, onChange }: {
  idPrefix: string; locations: LocationOption[]; selected: string[]; onChange: (ids: string[]) => void;
}) {
  if (locations.length === 0) return <p className="text-xs text-muted-foreground">No locations yet.</p>;
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">Works at</legend>
      {locations.map((l) => (
        <label key={l.id} htmlFor={`${idPrefix}-${l.id}`} className="flex items-center gap-2 text-sm">
          <input
            id={`${idPrefix}-${l.id}`}
            type="checkbox"
            className="size-4 rounded border-input accent-primary"
            checked={selected.includes(l.id)}
            onChange={(e) => onChange(e.target.checked ? [...selected, l.id] : selected.filter((id) => id !== l.id))}
          />
          <span>{l.name}{!l.isActive && <span className="text-muted-foreground"> (inactive)</span>}</span>
        </label>
      ))}
      <p className="text-xs text-muted-foreground">
        Says where someone works. It does not set their hours or mean they are free: check the diary before confirming an appointment.
      </p>
    </fieldset>
  );
}

const locationNames = (ids: string[], locations: LocationOption[]) =>
  locations.filter((l) => ids.includes(l.id)).map((l) => l.name);

function Row({ p, canManage, locations, onSaved }: { p: Practitioner; canManage: boolean; locations: LocationOption[]; onSaved: (p: Practitioner) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.displayName);
  const [kind, setKind] = useState(p.kind);
  const [colour, setColour] = useState(p.colour);
  const [locationIds, setLocationIds] = useState<string[]>(p.locationIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(body: Record<string, unknown>, ok: string) {
    setBusy(true); setError(null);
    const res = await api<Practitioner>("PATCH", `/api/practitioners/${p.id}`, body);
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success(ok);
    onSaved(res.data);
    setEditing(false);
  }

  if (!editing) {
    return (
      <li className="flex flex-wrap items-center gap-3 py-3">
        <span aria-hidden className="size-4 rounded-sm border" style={{ backgroundColor: p.colour }} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{p.displayName}</p>
          <p className="text-xs text-muted-foreground">
            {KIND_LABELS[p.kind] ?? p.kind}
            {" · "}
            {p.locationIds.length === 0 ? "No location set" : locationNames(p.locationIds, locations).join(", ")}
          </p>
        </div>
        {!p.isActive && <Badge variant="secondary">Inactive</Badge>}
        {canManage && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => save({ displayName: p.displayName, kind: p.kind, colour: p.colour, isActive: !p.isActive }, p.isActive ? "Practitioner deactivated" : "Practitioner reactivated")}>
              {p.isActive ? "Deactivate" : "Reactivate"}
            </Button>
          </div>
        )}
        <FormError message={error} />
      </li>
    );
  }
  return (
    <li className="py-3">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save({ displayName: name.trim(), kind, colour, isActive: p.isActive, locationIds }, "Practitioner saved"); }}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name" htmlFor={`pn-${p.id}`}><Input id={`pn-${p.id}`} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
          <Field label="Role" htmlFor={`pk-${p.id}`}>
            <select id={`pk-${p.id}`} className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <Field label="Colour" htmlFor={`pc-${p.id}`}><input id={`pc-${p.id}`} type="color" value={colour} onChange={(e) => setColour(e.target.value)} className="h-8 w-full rounded-lg border border-input bg-transparent" /></Field>
        </div>
        <LocationChecklist idPrefix={`pl-${p.id}`} locations={locations} selected={locationIds} onChange={setLocationIds} />
        {/*
          * Hours hang off the saved links, so only locations already saved for this practitioner
          * are offered: ticking a box here does not create the link until Save.
          */}
        <WorkingHoursEditor
          practitionerId={p.id}
          locations={locations.filter((l) => p.locationIds.includes(l.id))}
        />
        <FormError message={error} />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={busy || !name.trim()}>Save</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => { setEditing(false); setError(null); setLocationIds(p.locationIds); }}>Cancel</Button>
        </div>
      </form>
    </li>
  );
}

export function PractitionersManager({ canManage, locations }: { canManage: boolean; locations: LocationOption[] }) {
  const [list, setList] = useState<Practitioner[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("dentist");
  const [colour, setColour] = useState(COLOURS[0]);
  const [newLocationIds, setNewLocationIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<Practitioner[]>("GET", "/api/practitioners").then((res) => {
      if (!live) return;
      if (res.ok) setList(res.data ?? []); else setLoadError(res.message);
    });
    return () => { live = false; };
  }, []);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) { setError("Enter a name."); return; }
    setBusy(true); setError(null);
    const res = await api<Practitioner>("POST", "/api/practitioners", { displayName: name.trim(), kind, colour, locationIds: newLocationIds });
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success("Practitioner added");
    setList((l) => [...(l ?? []), res.data].sort((a, b) => a.displayName.localeCompare(b.displayName)));
    setName("");
    setNewLocationIds([]);
    setColour(COLOURS[((list?.length ?? 0) + 1) % COLOURS.length]);
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle className="text-base">Diaries</CardTitle></CardHeader>
        <CardContent>
          <FormError message={loadError} />
          {!list && !loadError && <p role="status" className="text-sm text-muted-foreground">Loading practitioners...</p>}
          {list && list.length === 0 && <p className="text-sm text-muted-foreground">No practitioners yet.</p>}
          <ul className="divide-y">
            {list?.map((p) => <Row key={p.id} p={p} canManage={canManage} locations={locations} onSaved={(n) => setList((l) => (l ?? []).map((x) => (x.id === n.id ? n : x)))} />)}
          </ul>
          {!canManage && list && <p className="mt-3 text-sm text-muted-foreground">Only the practice owner or a manager can change practitioners.</p>}
          <p className="mt-3 text-xs text-muted-foreground">Deactivated practitioners keep their past appointments but cannot be chosen for new ones.</p>
        </CardContent>
      </Card>

      {canManage && (
        <Card>
          <form onSubmit={add}>
            <CardHeader><CardTitle className="text-base">Add a practitioner</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Name" htmlFor="pr-name"><Input id="pr-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
                <Field label="Role" htmlFor="pr-kind">
                  <select id="pr-kind" className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
                    {Object.entries(KIND_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </Field>
                <Field label="Colour" htmlFor="pr-colour"><input id="pr-colour" type="color" value={colour} onChange={(e) => setColour(e.target.value)} className="h-8 w-full rounded-lg border border-input bg-transparent" /></Field>
              </div>
              <div>
                <LocationChecklist idPrefix="pr-loc" locations={locations} selected={newLocationIds} onChange={setNewLocationIds} />
              </div>
              <FormError message={error} />
              <Button type="submit" size="sm" disabled={busy}>Add practitioner</Button>
            </CardContent>
          </form>
        </Card>
      )}
    </div>
  );
}
