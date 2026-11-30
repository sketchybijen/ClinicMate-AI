"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { centsToPounds, poundsToCents } from "@/lib/knowledge/money";
import { api, errorText, type ServiceView } from "./api";
import { Field, FormErrors, SectionNote, StatusBadges, textareaClass } from "./ui";

/** Services and pricing. Edits are saved as drafts and reach patients only when published. */
function ServiceForm({ initial, onDone, onCancel }: { initial?: ServiceView; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(initial?.is_active ?? true);
  const [from, setFrom] = useState(initial?.price_is_from ?? false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const price = poundsToCents(String(f.get("price") ?? ""));
    if (!price.ok) return setError(price.message);
    const duration = String(f.get("duration") ?? "").trim();
    const body = {
      name: f.get("name"), category: f.get("category"), description: f.get("description"), additionalInfo: f.get("additionalInfo"), keywords: f.get("keywords"),
      priceCents: price.cents, priceIsFrom: from, durationMinutes: duration === "" ? null : Number(duration), isActive: active,
    };
    setBusy(true); setError(null);
    const r = initial ? await api("PATCH", `/api/services/${initial.id}`, body) : await api("POST", "/api/services", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success(initial ? "Saved as a draft. Publish to make it live." : "Added as a draft. Publish to make it live.");
    onDone();
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-muted/30 p-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Service name" htmlFor="svc-name"><Input id="svc-name" name="name" defaultValue={initial?.name} required maxLength={120} /></Field>
        <Field label="Category" htmlFor="svc-cat" hint="For example Examinations, Hygiene, Restorative"><Input id="svc-cat" name="category" defaultValue={initial?.category ?? ""} maxLength={60} /></Field>
        <Field label="Price (£)" htmlFor="svc-price" hint="Leave blank if the price varies. The AI will say it doesn't have a price.">
          <Input id="svc-price" name="price" inputMode="decimal" defaultValue={centsToPounds(initial?.price_cents)} placeholder="35" />
        </Field>
        <Field label="Duration (minutes)" htmlFor="svc-dur"><Input id="svc-dur" name="duration" inputMode="numeric" defaultValue={initial?.duration_minutes ?? ""} placeholder="45" /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><Checkbox checked={from} onCheckedChange={(c) => setFrom(Boolean(c))} /> Show as a &ldquo;from&rdquo; price</label>
      <Field label="Description" htmlFor="svc-desc"><textarea id="svc-desc" name="description" className={textareaClass} defaultValue={initial?.description ?? ""} maxLength={1000} /></Field>
      <Field label="Additional information" htmlFor="svc-info" hint="Administrative details, what to expect, anything patients should know. Quote only wording your clinicians have approved."><textarea id="svc-info" name="additionalInfo" className={textareaClass} defaultValue={initial?.additional_info ?? ""} maxLength={1000} /></Field>
      <Field label="Also known as" htmlFor="svc-kw" hint="Other names patients use, separated by commas, for example: scale and polish, clean, hygienist. This helps the AI recognise the service."><Input id="svc-kw" name="keywords" defaultValue={initial?.keywords ?? ""} maxLength={300} /></Field>
      <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} /> Currently offered</label>
      <FormErrors message={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : initial ? "Save changes" : "Add service"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

export function ServicesSection({ services, canEdit, refresh }: { services: ServiceView[]; canEdit: boolean; refresh: () => void }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);

  async function remove(s: ServiceView) {
    if (!window.confirm(`Delete "${s.name}"? Patients will stop being told about it straight away.`)) return;
    const r = await api("DELETE", `/api/services/${s.id}`);
    if (r.ok) { toast.success("Deleted"); refresh(); } else toast.error(errorText(r));
  }

  return (
    <Card id="services">
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div><CardTitle>Services and pricing</CardTitle><CardDescription>What you offer and what it costs. The AI only quotes prices listed here.</CardDescription></div>
          {canEdit && editing !== "new" && <Button size="sm" onClick={() => setEditing("new")}><Plus className="size-4" /> Add service</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {editing === "new" && <ServiceForm onCancel={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />}
        {services.length === 0 && editing !== "new" && <SectionNote>No services yet. Add your first service so the AI can answer price questions.</SectionNote>}
        {services.map((s) => editing === s.id ? (
          <ServiceForm key={s.id} initial={s} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />
        ) : (
          <div key={s.id} className="flex items-start justify-between gap-3 rounded-xl border p-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{s.name}</p>
                <StatusBadges row={s} inactive={!s.is_active} />
              </div>
              <p className="text-sm text-muted-foreground">
                {s.price_cents === null ? "No price listed" : `${s.price_is_from ? "From " : ""}£${centsToPounds(s.price_cents)}`}
                {s.duration_minutes ? ` · ${s.duration_minutes} min` : ""}{s.category ? ` · ${s.category}` : ""}
              </p>
              {s.keywords && <p className="text-xs text-muted-foreground">Also known as: {s.keywords}</p>}
            </div>
            {canEdit && (
              <div className="flex shrink-0 gap-1">
                <Button size="icon-sm" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s.id)}><Pencil className="size-4" /></Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => remove(s)}><Trash2 className="size-4" /></Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
