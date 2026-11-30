"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, History, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { KnowledgeOverviewDto, ServiceDto } from "@/lib/knowledge/dto";
import { centsToPounds, poundsToCents } from "@/lib/knowledge/money";
import { api, blankToNull, errorText, formatDate, formatWhen } from "./api";
import { HistoryDialog } from "./history-dialog";
import { AssistantLine, Field, FormErrors, ScopeBadge, SectionNote, StatusBadge, selectClass, textareaClass } from "./ui";

type Location = { id: string; name: string };

/** Add or edit a service (a treatment or appointment type with an optional price). Saved as a draft. */
function ServiceEditor({ service, services, locations, onOpenChange }: { service?: ServiceDto; services: ServiceDto[]; locations: Location[]; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const v = { ...service, ...(service?.pending ?? {}) } as Partial<ServiceDto>;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(v.isActive ?? true);
  const [from, setFrom] = useState(v.priceIsFrom ?? false);
  const [aiVisible, setAiVisible] = useState(service?.aiVisible ?? true);
  const [locationId, setLocationId] = useState(service?.locationId ?? "");
  const [overrides, setOverrides] = useState(service?.overridesServiceId ?? "");
  const broader = services.filter((s) => !s.locationId && s.status !== "archived" && s.id !== service?.id);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const price = poundsToCents(String(f.get("price") ?? ""));
    if (!price.ok) return setError(price.message);
    const duration = String(f.get("duration") ?? "").trim();
    const content = {
      name: String(f.get("name") ?? "").trim(), category: blankToNull(f.get("category")), description: blankToNull(f.get("description")),
      additionalInfo: blankToNull(f.get("additionalInfo")), keywords: blankToNull(f.get("keywords")),
      priceCents: price.cents, priceIsFrom: from, durationMinutes: duration === "" ? null : Number(duration), isActive: active,
      effectiveFrom: blankToNull(f.get("effectiveFrom")), expiresOn: blankToNull(f.get("expiresOn")),
    };
    setBusy(true); setError(null);
    const r = service
      ? await api("PATCH", `/api/services/${service.id}`, content)
      : await api("POST", "/api/services", { ...content, aiVisible, ...(locationId ? { locationId } : {}), ...(locationId && overrides ? { overridesServiceId: overrides } : {}) });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success(service ? "Saved as a draft. Publish to make it live." : "Added as a draft. Publish to make it live.");
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{service ? `Edit: ${service.name}` : "Add a service or treatment"}</DialogTitle>
          <DialogDescription>The assistant only quotes prices listed here.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" htmlFor="svc-name"><Input id="svc-name" name="name" defaultValue={v.name} required maxLength={120} /></Field>
            <Field label="Category" htmlFor="svc-cat" hint="For example Examinations, Hygiene, Restorative"><Input id="svc-cat" name="category" defaultValue={v.category ?? ""} maxLength={60} /></Field>
            <Field label="Price (£)" htmlFor="svc-price" hint="Leave blank if the price varies. The assistant will say it doesn't have a price.">
              <Input id="svc-price" name="price" inputMode="decimal" defaultValue={centsToPounds(v.priceCents)} placeholder="35" />
            </Field>
            <Field label="Duration (minutes)" htmlFor="svc-dur"><Input id="svc-dur" name="duration" inputMode="numeric" defaultValue={v.durationMinutes ?? ""} placeholder="45" /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={from} onCheckedChange={(c) => setFrom(Boolean(c))} /> Show as a &ldquo;from&rdquo; price</label>
          <Field label="Description" htmlFor="svc-desc" hint="Administrative: what the appointment is for and how long it takes."><textarea id="svc-desc" name="description" className={textareaClass} defaultValue={v.description ?? ""} maxLength={1000} /></Field>
          <Field label="Additional information" htmlFor="svc-info" hint="Quote only wording your clinicians have approved. The assistant repeats it and adds nothing."><textarea id="svc-info" name="additionalInfo" className={textareaClass} defaultValue={v.additionalInfo ?? ""} maxLength={1000} /></Field>
          <Field label="Also known as" htmlFor="svc-kw" hint="Other names patients use, separated by commas, for example: scale and polish, clean, hygienist."><Input id="svc-kw" name="keywords" defaultValue={v.keywords ?? ""} maxLength={300} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Takes effect on" htmlFor="svc-from" hint="Optional."><Input id="svc-from" name="effectiveFrom" type="date" defaultValue={v.effectiveFrom ?? ""} /></Field>
            <Field label="Stops being used after" htmlFor="svc-to" hint="Optional."><Input id="svc-to" name="expiresOn" type="date" defaultValue={v.expiresOn ?? ""} /></Field>
          </div>
          {!service && locations.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Where is it offered?" htmlFor="svc-loc" hint="Choose a location to give that site its own price or details.">
                <select id="svc-loc" className={selectClass} value={locationId} onChange={(e) => { setLocationId(e.target.value); setOverrides(""); }}>
                  <option value="">All locations</option>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name} only</option>)}
                </select>
              </Field>
              {locationId && broader.length > 0 && (
                <Field label="This replaces" htmlFor="svc-over" hint="Optional. Hidden from the assistant at this location.">
                  <select id="svc-over" className={selectClass} value={overrides} onChange={(e) => setOverrides(e.target.value)}>
                    <option value="">Nothing (adds to the others)</option>
                    {broader.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} aria-label="Currently offered" /> Currently offered</label>
            {!service && <label className="flex items-center gap-2 text-sm"><Switch checked={aiVisible} onCheckedChange={setAiVisible} aria-label="Assistant can use this" /> Assistant can use this</label>}
          </div>
          <FormErrors message={error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : service ? "Save as draft" : "Add as draft"}</Button>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ServiceRow({ service: s, services, locations, can }: { service: ServiceDto; services: ServiceDto[]; locations: Location[]; can: KnowledgeOverviewDto["can"] }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = { ...s, ...(s.pending ?? {}) };
  const neverPublished = s.status === "draft" && !s.publishedAt;

  async function act(label: string, method: string, url: string, body?: unknown, confirm?: string) {
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    const r = await api(method, url, body);
    setBusy(false);
    if (!r.ok) { toast.error(errorText(r)); return; }
    toast.success(label);
    router.refresh();
  }

  return (
    <div className={`space-y-1.5 rounded-xl border p-3 ${s.status === "archived" ? "bg-muted/30" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{shown.name}</p>
            <ScopeBadge scope={s.locationId ? "location" : "practice"} locationName={s.locationName} />
            <StatusBadge status={s.status} versionNo={s.versionNo} hasPending={s.hasPendingChanges} />
            {!shown.isActive && <Badge variant="secondary">Not currently offered</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">
            {shown.priceCents === null ? "No price listed" : `${shown.priceIsFrom ? "From " : ""}£${centsToPounds(shown.priceCents)}`}
            {shown.durationMinutes ? ` · ${shown.durationMinutes} min` : ""}{shown.category ? ` · ${shown.category}` : ""}
          </p>
          {shown.description && <p className="text-sm text-muted-foreground">{shown.description}</p>}
          {s.hasPendingChanges && s.status === "published" && <p className="text-xs text-warning-foreground">Showing your unpublished edit. Patients still get the published version until you publish.</p>}
          {shown.keywords && <p className="text-xs text-muted-foreground">Also known as: {shown.keywords}</p>}
          {(shown.effectiveFrom || shown.expiresOn) && <p className="text-xs text-muted-foreground">{shown.effectiveFrom ? `From ${formatDate(shown.effectiveFrom)}` : ""}{shown.effectiveFrom && shown.expiresOn ? " · " : ""}{shown.expiresOn ? `Until ${formatDate(shown.expiresOn)}` : ""}</p>}
          {s.overridesServiceId && <p className="text-xs text-muted-foreground">Overrides: {services.find((x) => x.id === s.overridesServiceId)?.name ?? "another service"}</p>}
          <AssistantLine use={s.assistant} />
          <p className="text-xs text-muted-foreground">{s.createdByName ? `Created by ${s.createdByName}. ` : ""}Updated {formatWhen(s.updatedAt)}{s.updatedByName ? ` by ${s.updatedByName}` : ""}.</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {can.edit && s.status !== "archived" && (
            <label className="flex items-center gap-2 text-xs">
              <Switch size="sm" checked={s.aiVisible} disabled={busy} aria-label={`Assistant can use ${shown.name}`}
                onCheckedChange={(v) => act(v ? "The assistant can use this" : "Hidden from the assistant", "PATCH", `/api/services/${s.id}`, { aiVisible: v })} />
              Assistant can use this
            </label>
          )}
          <div className="flex gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={`History of ${shown.name}`} onClick={() => setHistory(true)}><History className="size-4" /></Button>
            {can.edit && s.status !== "archived" && <Button size="icon-sm" variant="ghost" aria-label={`Edit ${shown.name}`} onClick={() => setEditing(true)}><Pencil className="size-4" /></Button>}
            {can.edit && s.status !== "archived" && (
              <Button size="icon-sm" variant="ghost" aria-label={`Archive ${shown.name}`} disabled={busy}
                onClick={() => act("Archived. The assistant has stopped using it.", "POST", `/api/services/${s.id}/archive`, undefined, `Archive "${shown.name}"? The assistant stops quoting it straight away. You can restore it later.`)}><Archive className="size-4" /></Button>
            )}
            {can.edit && s.status === "archived" && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act("Restored as a draft. Publish to make it live.", "POST", `/api/services/${s.id}/unarchive`)}><ArchiveRestore className="size-4" /> Restore as draft</Button>
            )}
            {can.edit && neverPublished && (
              <Button size="icon-sm" variant="ghost" aria-label={`Delete ${shown.name}`} disabled={busy}
                onClick={() => act("Deleted", "DELETE", `/api/services/${s.id}`, undefined, `Delete the draft "${shown.name}"? It has never been published.`)}><Trash2 className="size-4" /></Button>
            )}
          </div>
        </div>
      </div>
      {editing && <ServiceEditor service={s} services={services} locations={locations} onOpenChange={setEditing} />}
      {history && <HistoryDialog open onOpenChange={setHistory} title={shown.name} baseUrl={`/api/services/${s.id}`} canRestore={can.edit} />}
    </div>
  );
}

/** Services and prices: the structured list the assistant quotes from. Edits are drafts until published. */
export function ServicesSection({ services, locations, can }: { services: ServiceDto[]; locations: Location[]; can: KnowledgeOverviewDto["can"] }) {
  const [adding, setAdding] = useState(false);
  const live = services.filter((s) => s.status !== "archived");
  const archived = services.filter((s) => s.status === "archived");
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><CardTitle>Services and prices</CardTitle><CardDescription>What you offer and what it costs. The assistant only quotes prices listed here.</CardDescription></div>
          {can.edit && <Button size="sm" onClick={() => setAdding(true)}><Plus className="size-4" /> Add service</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {live.length === 0 && <SectionNote>No services yet. Add your first service so the assistant can answer price questions.</SectionNote>}
        {live.map((s) => <ServiceRow key={s.id} service={s} services={services} locations={locations} can={can} />)}
        {archived.length > 0 && (
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-medium">Archived ({archived.length})</summary>
            <div className="mt-3 space-y-3">{archived.map((s) => <ServiceRow key={s.id} service={s} services={services} locations={locations} can={can} />)}</div>
          </details>
        )}
      </CardContent>
      {adding && <ServiceEditor services={services} locations={locations} onOpenChange={setAdding} />}
    </Card>
  );
}
