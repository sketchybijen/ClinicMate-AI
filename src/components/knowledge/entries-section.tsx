"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, errorText, type EntryView } from "./api";
import { Field, FormErrors, SectionNote, StatusBadges, selectClass, textareaClass } from "./ui";

const KINDS = [
  { value: "info", label: "Information", hint: "Anything else customers may ask about, for example aftercare or what to bring." },
  { value: "promotion", label: "Promotion", hint: "An offer. Set an end date and it stops being mentioned automatically." },
  { value: "instruction", label: "Special instruction", hint: "A standing instruction, such as how you want walk-in requests handled." },
] as const;

function EntryForm({ initial, onDone, onCancel }: { initial?: EntryView; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(initial?.is_active ?? true);
  const [kind, setKind] = useState<string>(initial?.kind ?? "info");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { kind, title: f.get("title"), body: f.get("body"), keywords: f.get("keywords"), expiresOn: f.get("expiresOn"), isActive: active };
    setBusy(true); setError(null);
    const r = initial ? await api("PATCH", `/api/knowledge/entries/${initial.id}`, body) : await api("POST", "/api/knowledge/entries", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success(initial ? "Saved as a draft. Publish to make it live." : "Added as a draft. Publish to make it live.");
    onDone();
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-muted/30 p-4">
      <Field label="Type" htmlFor="ent-kind" hint={KINDS.find((k) => k.value === kind)?.hint}>
        <select id="ent-kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value)}>
          {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
      </Field>
      <Field label="Title" htmlFor="ent-title"><Input id="ent-title" name="title" defaultValue={initial?.title} required maxLength={150} /></Field>
      <Field label="Details" htmlFor="ent-body" hint="The AI repeats this word for word, so write it as you want customers to read it."><textarea id="ent-body" name="body" className={textareaClass} defaultValue={initial?.body} required maxLength={2000} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Other words customers might use" htmlFor="ent-kw" hint="Optional, separated by commas."><Input id="ent-kw" name="keywords" defaultValue={initial?.keywords ?? ""} maxLength={300} /></Field>
        <Field label="Stop using on (optional)" htmlFor="ent-exp"><Input id="ent-exp" name="expiresOn" type="date" defaultValue={initial?.expires_on ?? ""} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} /> Use this information</label>
      <FormErrors message={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : initial ? "Save changes" : "Add"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

export function EntriesSection({ entries, canEdit, refresh }: { entries: EntryView[]; canEdit: boolean; refresh: () => void }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const today = new Date().toISOString().slice(0, 10);

  async function remove(e: EntryView) {
    if (!window.confirm(`Delete "${e.title}"? Customers will stop hearing about it straight away.`)) return;
    const r = await api("DELETE", `/api/knowledge/entries/${e.id}`);
    if (r.ok) { toast.success("Deleted"); refresh(); } else toast.error(errorText(r));
  }

  return (
    <Card id="custom">
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div><CardTitle>Custom information</CardTitle><CardDescription>Your own notes, promotions, aftercare and special instructions.</CardDescription></div>
          {canEdit && editing !== "new" && <Button size="sm" onClick={() => setEditing("new")}><Plus className="size-4" /> Add</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {editing === "new" && <EntryForm onCancel={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />}
        {entries.length === 0 && editing !== "new" && <SectionNote>Nothing here yet. Add a promotion or any information that doesn&apos;t fit elsewhere.</SectionNote>}
        {entries.map((e) => editing === e.id ? (
          <EntryForm key={e.id} initial={e} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />
        ) : (
          <div key={e.id} className="flex items-start justify-between gap-3 rounded-xl border p-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium">{e.title}</p>
                <Badge variant="secondary">{KINDS.find((k) => k.value === e.kind)?.label}</Badge>
                <StatusBadges row={e} inactive={!e.is_active} />
                {e.expires_on && <Badge variant="secondary">{e.expires_on < today ? "Expired" : `Until ${e.expires_on}`}</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">{e.body}</p>
            </div>
            {canEdit && (
              <div className="flex shrink-0 gap-1">
                <Button size="icon-sm" variant="ghost" aria-label={`Edit ${e.title}`} onClick={() => setEditing(e.id)}><Pencil className="size-4" /></Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Delete ${e.title}`} onClick={() => remove(e)}><Trash2 className="size-4" /></Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
