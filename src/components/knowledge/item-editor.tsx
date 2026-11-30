"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { CategoryDto, KnowledgeItemDto, KnowledgeOverviewDto, KnowledgeScope } from "@/lib/knowledge/dto";
import { api, blankToNull, errorText } from "./api";
import { Field, FormErrors, QUOTE_ONLY_NOTE, selectClass, textareaClass } from "./ui";

const MAX_BODY = 4000;

/** What the title and body mean in each category, so staff see plain words rather than "title" and "body". */
const LABELS: Record<string, { title: string; body: string; titleHint?: string; bodyHint?: string }> = {
  faqs: { title: "Question", body: "Answer", titleHint: "Write it the way a patient would ask it." },
  policies: { title: "Policy name", body: "Policy wording", bodyHint: "The assistant quotes your wording exactly." },
  clinicians: { title: "Name", body: "About", bodyHint: "Role, sites and languages spoken. Administrative information only." },
  payment_options: { title: "Option", body: "Details" },
  promotions: { title: "Offer", body: "Details and conditions", bodyHint: "Only offers listed here are ever mentioned. Set an expiry date so old offers stop automatically." },
};
const DEFAULT_LABELS = { title: "Title", body: "Details" };

/** Standard single-value items. Only one live item per slot and scope; a narrower scope overrides a broader one. */
const SLOT_OPTIONS: Record<string, { value: string; label: string }[]> = {
  policies: [
    { value: "cancellation_policy", label: "Cancellation policy" }, { value: "deposit_policy", label: "Deposit policy" },
    { value: "late_arrival_policy", label: "Late arrival policy" }, { value: "refund_policy", label: "Refund policy" },
  ],
  payment_options: [{ value: "payment_methods", label: "Payment methods" }],
  preparation: [{ value: "appointment_preparation", label: "Appointment preparation" }],
  practice_information: [{ value: "booking_instructions", label: "How to book" }, { value: "greeting_message", label: "Greeting" }],
  opening_hours_locations: [{ value: "parking_directions", label: "Parking and directions" }],
};

type Can = KnowledgeOverviewDto["can"];

export function ItemEditor({ open, onOpenChange, category, item, items, locations, can }: {
  open: boolean; onOpenChange: (open: boolean) => void; category: CategoryDto; item?: KnowledgeItemDto;
  items: KnowledgeItemDto[]; locations: { id: string; name: string }[]; can: Can;
}) {
  const router = useRouter();
  const editing = Boolean(item);
  const v = item?.pending ?? item;
  const labels = LABELS[category.key] ?? DEFAULT_LABELS;
  const slots = SLOT_OPTIONS[category.key] ?? [];

  const [scope, setScope] = useState<KnowledgeScope>(item?.scope ?? "practice");
  const [locationId, setLocationId] = useState(item?.locationId ?? locations[0]?.id ?? "");
  const [slot, setSlot] = useState(item?.slot ?? "");
  const [overrides, setOverrides] = useState(item?.overridesItemId ?? "");
  const [aiVisible, setAiVisible] = useState(item?.aiVisible ?? true);
  const [bodyLength, setBodyLength] = useState((v?.body ?? "").length);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Items this one could replace: same category, broader scope.
  const broader = items.filter((i) => i.category === category.key && i.status !== "archived" && i.id !== item?.id &&
    ((scope === "location" && i.scope !== "location") || (scope === "practice" && i.scope === "organisation")));

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const data = category.key === "clinicians" ? { ...(item?.data ?? {}), role: blankToNull(f.get("role")) ?? undefined } : item?.data;
    const content = {
      title: String(f.get("title") ?? "").trim(), body: String(f.get("body") ?? "").trim(), keywords: blankToNull(f.get("keywords")),
      effectiveFrom: blankToNull(f.get("effectiveFrom")), expiresOn: blankToNull(f.get("expiresOn")), ...(data ? { data } : {}),
    };
    setBusy(true); setError(null);
    const r = item
      ? await api("PATCH", `/api/knowledge/items/${item.id}`, content)
      : await api("POST", "/api/knowledge/items", {
        ...content, scope, category: category.key, aiVisible,
        ...(scope === "location" ? { locationId } : {}), ...(slot ? { slot } : {}), ...(overrides ? { overridesItemId: overrides } : {}),
      });
    setBusy(false);
    if (!r.ok) { setError(r.code === "conflict" ? `${errorText(r)} Edit the existing item instead, or choose a different scope.` : errorText(r)); return; }
    toast.success(editing ? "Saved as a draft. Publish to make it live." : "Added as a draft. Publish to make it live.");
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit: ${item!.title}` : `Add to ${category.label}`}</DialogTitle>
          <DialogDescription>{category.description}</DialogDescription>
        </DialogHeader>

        {category.aiHandling === "quote_only" && (
          <div role="note" className="flex gap-2 rounded-lg border border-warning-foreground/20 bg-warning p-3 text-sm text-warning-foreground">
            <Stethoscope className="mt-0.5 size-4 shrink-0" /><p>{QUOTE_ONLY_NOTE}</p>
          </div>
        )}
        {item?.scope === "organisation" && (
          <p role="note" className="rounded-lg border bg-muted/50 p-3 text-sm">Shared with every practice in your group. Changes apply to all of them once published.</p>
        )}

        <form onSubmit={submit} className="space-y-4">
          {!editing && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Who is this for?" htmlFor="ki-scope">
                <select id="ki-scope" className={selectClass} value={scope} onChange={(e) => { setScope(e.target.value as KnowledgeScope); setOverrides(""); }}>
                  <option value="practice">This practice</option>
                  {locations.length > 0 && <option value="location">A specific location</option>}
                  {can.editShared && <option value="organisation">All practices in the group</option>}
                </select>
              </Field>
              {scope === "location" && (
                <Field label="Location" htmlFor="ki-location">
                  <select id="ki-location" className={selectClass} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
                    {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                </Field>
              )}
            </div>
          )}

          <Field label={labels.title} htmlFor="ki-title" hint={labels.titleHint}>
            <Input id="ki-title" name="title" defaultValue={v?.title ?? ""} required maxLength={300} />
          </Field>
          <Field label={labels.body} htmlFor="ki-body" hint={labels.bodyHint ?? `${bodyLength} / ${MAX_BODY} characters`}>
            <textarea id="ki-body" name="body" className={textareaClass} defaultValue={v?.body ?? ""} required maxLength={MAX_BODY} rows={6}
              onChange={(e) => setBodyLength(e.target.value.length)} />
          </Field>
          {category.key === "clinicians" && (
            <Field label="Role or job title" htmlFor="ki-role"><Input id="ki-role" name="role" defaultValue={String((v?.data as { role?: string } | undefined)?.role ?? "")} maxLength={80} /></Field>
          )}
          <Field label="Also known as" htmlFor="ki-kw" hint="Other words patients use, separated by commas. This helps the assistant find it.">
            <Input id="ki-kw" name="keywords" defaultValue={v?.keywords ?? ""} maxLength={300} />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Takes effect on" htmlFor="ki-from" hint="Optional. Leave blank to apply as soon as it is published.">
              <Input id="ki-from" name="effectiveFrom" type="date" defaultValue={v?.effectiveFrom ?? ""} />
            </Field>
            <Field label="Stops being used after" htmlFor="ki-to" hint="Optional. For offers and temporary notices.">
              <Input id="ki-to" name="expiresOn" type="date" defaultValue={v?.expiresOn ?? ""} />
            </Field>
          </div>

          {!editing && slots.length > 0 && (
            <Field label="Standard item" htmlFor="ki-slot" hint="Standard items have one version per practice. A location version replaces the practice version for that site.">
              <select id="ki-slot" className={selectClass} value={slot} onChange={(e) => setSlot(e.target.value)}>
                <option value="">Other (not a standard item)</option>
                {slots.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </Field>
          )}
          {editing && item?.slot && <p className="text-xs text-muted-foreground">Standard item: {item.slot.replace(/_/g, " ")}</p>}

          {!editing && broader.length > 0 && (
            <Field label="This replaces" htmlFor="ki-overrides" hint="Optional. The replaced item is hidden from the assistant wherever this one applies.">
              <select id="ki-overrides" className={selectClass} value={overrides} onChange={(e) => setOverrides(e.target.value)}>
                <option value="">Nothing (adds to the others)</option>
                {broader.map((i) => <option key={i.id} value={i.id}>{i.title} ({i.scope === "organisation" ? "shared" : "this practice"})</option>)}
              </select>
            </Field>
          )}
          {editing && item?.overridesTitle && <p className="text-xs text-muted-foreground">This replaces: {item.overridesTitle}</p>}

          {!editing && (
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={aiVisible} onCheckedChange={setAiVisible} aria-label="Assistant can use this" /> Assistant can use this
            </label>
          )}

          <FormErrors message={error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : editing ? "Save as draft" : "Add as draft"}</Button>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
