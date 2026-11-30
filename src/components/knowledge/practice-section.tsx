"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { History, MapPin, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { OpeningHoursEditor } from "@/components/settings/opening-hours-editor";
import type { KnowledgeOverviewDto, LocationKnowledgeDto } from "@/lib/knowledge/dto";
import type { OpeningHours } from "@/lib/validation/practice";
import { api, blankToNull, errorText } from "./api";
import { HistoryDialog } from "./history-dialog";
import { Field, FormErrors, SectionNote } from "./ui";

type Can = KnowledgeOverviewDto["can"];
const DAY_LABELS: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

function hoursSummary(h: Record<string, unknown>): string {
  const parts = Object.entries(DAY_LABELS).flatMap(([k, label]) => {
    const d = h[k] as { open?: string; close?: string; closed?: boolean } | undefined;
    if (!d) return [];
    return [d.closed ? `${label} closed` : `${label} ${d.open}–${d.close}`];
  });
  return parts.length ? parts.join(" · ") : "No opening hours set";
}

/** Add or edit a location. Name and active flag apply straight away; address, contact details and hours are drafts. */
function LocationEditor({ location, onOpenChange }: { location?: LocationKnowledgeDto; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const v = { ...location, ...(location?.pending ?? {}) } as Partial<LocationKnowledgeDto>;
  const [hours, setHours] = useState<OpeningHours>((v.openingHours ?? {}) as OpeningHours);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = {
      name: String(f.get("name") ?? "").trim(),
      addressLine1: blankToNull(f.get("addressLine1")), addressLine2: blankToNull(f.get("addressLine2")), city: blankToNull(f.get("city")),
      postcode: blankToNull(f.get("postcode")), phone: blankToNull(f.get("phone")), email: blankToNull(f.get("email")), website: blankToNull(f.get("website")),
      openingHours: hours,
    };
    setBusy(true); setError(null);
    const r = location ? await api("PATCH", `/api/locations/${location.id}`, body) : await api("POST", "/api/locations", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success(location ? "Saved. Address and hours are drafts until you publish." : "Location added. Publish to make its details live.");
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{location ? `Edit: ${location.name}` : "Add a location"}</DialogTitle>
          <DialogDescription>The name applies straight away. Address, contact details and opening hours are saved as a draft and reach patients when you publish.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Location name" htmlFor="loc-name"><Input id="loc-name" name="name" defaultValue={location?.name ?? ""} required maxLength={120} /></Field>
          <Field label="Address line 1" htmlFor="loc-a1"><Input id="loc-a1" name="addressLine1" defaultValue={v.addressLine1 ?? ""} maxLength={120} autoComplete="off" /></Field>
          <Field label="Address line 2 (optional)" htmlFor="loc-a2"><Input id="loc-a2" name="addressLine2" defaultValue={v.addressLine2 ?? ""} maxLength={120} autoComplete="off" /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Town or city" htmlFor="loc-city"><Input id="loc-city" name="city" defaultValue={v.city ?? ""} maxLength={80} /></Field>
            <Field label="Postcode" htmlFor="loc-pc"><Input id="loc-pc" name="postcode" defaultValue={v.postcode ?? ""} placeholder="SW1A 1AA" /></Field>
            <Field label="Phone (UK)" htmlFor="loc-phone"><Input id="loc-phone" name="phone" type="tel" defaultValue={v.phone ?? ""} placeholder="020 7946 0958" /></Field>
            <Field label="Email" htmlFor="loc-email"><Input id="loc-email" name="email" type="email" defaultValue={v.email ?? ""} /></Field>
          </div>
          <Field label="Website" htmlFor="loc-web"><Input id="loc-web" name="website" defaultValue={v.website ?? ""} placeholder="https://" /></Field>
          <div className="space-y-2"><p className="text-sm font-medium">Opening hours</p><OpeningHoursEditor value={hours} onChange={setHours} /></div>
          <FormErrors message={error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : location ? "Save" : "Add location"}</Button>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LocationRow({ location: l, can }: { location: LocationKnowledgeDto; can: Can }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = { ...l, ...(l.pending ?? {}) };
  const address = [shown.addressLine1, shown.addressLine2, shown.city, shown.postcode].filter(Boolean).join(", ");

  async function setActive(isActive: boolean) {
    setBusy(true);
    const r = await api("PATCH", `/api/locations/${l.id}`, { isActive });
    setBusy(false);
    if (!r.ok) { toast.error(errorText(r)); return; }
    router.refresh();
  }

  return (
    <div className="space-y-1.5 rounded-xl border p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="flex items-center gap-1.5 font-medium"><MapPin className="size-4 text-muted-foreground" /> {l.name}</p>
            {l.isPrimary && <Badge variant="outline">Main location</Badge>}
            {!l.isActive && <Badge variant="secondary">Not active</Badge>}
            {l.hasPendingChanges && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Pending changes</Badge>}
            {l.publishedAt === null && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Not published yet</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">{address || "No address yet"}{shown.phone ? ` · ${shown.phone}` : ""}</p>
          <p className="text-xs text-muted-foreground">{hoursSummary(shown.openingHours)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {can.manageLocations && !l.isPrimary && (
            <label className="flex items-center gap-2 text-xs"><Switch size="sm" checked={l.isActive} disabled={busy} onCheckedChange={setActive} aria-label={`${l.name} is active`} /> Active</label>
          )}
          <div className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={`History of ${l.name}`} onClick={() => setHistory(true)}><History className="size-4" /></Button>
            {can.manageLocations && <Button size="icon-sm" variant="ghost" aria-label={`Edit ${l.name}`} onClick={() => setEditing(true)}><Pencil className="size-4" /></Button>}
          </div>
        </div>
      </div>
      {editing && <LocationEditor location={l} onOpenChange={setEditing} />}
      {history && <HistoryDialog open onOpenChange={setHistory} title={l.name} baseUrl={`/api/locations/${l.id}`} canRestore={can.manageLocations} />}
    </div>
  );
}

/** The practice name, and every location with its address, contact details and opening hours. */
export function PracticeSection({ practice, locations, can }: { practice: KnowledgeOverviewDto["practice"]; locations: LocationKnowledgeDto[]; can: Can }) {
  const router = useRouter();
  const [editingName, setEditingName] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shownName = practice.pendingName ?? practice.name;

  async function saveName(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
    setBusy(true); setError(null);
    const r = await api("PATCH", "/api/knowledge/business", { name });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success("Saved as a draft. Publish to make it live.");
    setEditingName(false);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader><CardTitle>Practice name</CardTitle><CardDescription>How the assistant refers to your practice.</CardDescription></CardHeader>
        <CardContent>
          {editingName ? (
            <form onSubmit={saveName} className="max-w-md space-y-3">
              <Field label="Practice name" htmlFor="prac-name"><Input id="prac-name" name="name" defaultValue={shownName} required maxLength={120} /></Field>
              <FormErrors message={error} />
              <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save as draft"}</Button><Button type="button" variant="ghost" onClick={() => setEditingName(false)}>Cancel</Button></div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-lg font-medium">{shownName}</p>
              {practice.pendingName && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Pending change (live name: {practice.name})</Badge>}
              {can.edit && <Button size="sm" variant="outline" onClick={() => setEditingName(true)}><Pencil className="size-4" /> Rename</Button>}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><CardTitle>Locations</CardTitle><CardDescription>Address, contact details and opening hours for each site. The assistant answers location questions from these.</CardDescription></div>
            {can.manageLocations && <Button size="sm" onClick={() => setAdding(true)}><Plus className="size-4" /> Add location</Button>}
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {locations.length === 0 && <SectionNote>No locations yet.</SectionNote>}
          {locations.map((l) => <LocationRow key={l.id} location={l} can={can} />)}
        </CardContent>
      </Card>
      {adding && <LocationEditor onOpenChange={setAdding} />}
    </div>
  );
}
