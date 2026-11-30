"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, errorText, type FaqView } from "./api";
import { Field, FormErrors, SectionNote, StatusBadges, textareaClass } from "./ui";

function FaqForm({ initial, onDone, onCancel }: { initial?: FaqView; onDone: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(initial?.is_active ?? true);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body = { question: f.get("question"), answer: f.get("answer"), keywords: f.get("keywords"), isActive: active };
    setBusy(true); setError(null);
    const r = initial ? await api("PATCH", `/api/faqs/${initial.id}`, body) : await api("POST", "/api/faqs", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    toast.success(initial ? "Saved as a draft. Publish to make it live." : "Added as a draft. Publish to make it live.");
    onDone();
  }

  return (
    <form onSubmit={submit} className="space-y-4 rounded-xl border bg-muted/30 p-4">
      <Field label="Question" htmlFor="faq-q"><Input id="faq-q" name="question" defaultValue={initial?.question} required maxLength={300} placeholder="Do you take walk-ins?" /></Field>
      <Field label="Answer" htmlFor="faq-a" hint="The AI repeats your answer word for word, so write it as you want patients to read it.">
        <textarea id="faq-a" name="answer" className={textareaClass} defaultValue={initial?.answer} required maxLength={2000} />
      </Field>
      <Field label="Other ways patients ask this" htmlFor="faq-kw" hint="Optional, separated by commas, for example: drop in, turn up, without an appointment, same day.">
        <Input id="faq-kw" name="keywords" defaultValue={initial?.keywords ?? ""} maxLength={300} />
      </Field>
      <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} /> Use this answer</label>
      <FormErrors message={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{busy ? "Saving…" : initial ? "Save changes" : "Add FAQ"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

export function FaqsSection({ faqs, canEdit, refresh }: { faqs: FaqView[]; canEdit: boolean; refresh: () => void }) {
  const [editing, setEditing] = useState<string | "new" | null>(null);

  async function remove(f: FaqView) {
    if (!window.confirm("Delete this FAQ? Patients will stop getting this answer straight away.")) return;
    const r = await api("DELETE", `/api/faqs/${f.id}`);
    if (r.ok) { toast.success("Deleted"); refresh(); } else toast.error(errorText(r));
  }

  return (
    <Card id="faqs">
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div><CardTitle>FAQs</CardTitle><CardDescription>Questions patients ask often, and the answers you want them to get.</CardDescription></div>
          {canEdit && editing !== "new" && <Button size="sm" onClick={() => setEditing("new")}><Plus className="size-4" /> Add FAQ</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {editing === "new" && <FaqForm onCancel={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />}
        {faqs.length === 0 && editing !== "new" && <SectionNote>No FAQs yet. Add the questions you answer most, such as walk-ins, parking and payment.</SectionNote>}
        {faqs.map((f) => editing === f.id ? (
          <FaqForm key={f.id} initial={f} onCancel={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />
        ) : (
          <div key={f.id} className="flex items-start justify-between gap-3 rounded-xl border p-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2"><p className="font-medium">{f.question}</p><StatusBadges row={f} inactive={!f.is_active} /></div>
              <p className="text-sm text-muted-foreground">{f.answer}</p>
            </div>
            {canEdit && (
              <div className="flex shrink-0 gap-1">
                <Button size="icon-sm" variant="ghost" aria-label="Edit FAQ" onClick={() => setEditing(f.id)}><Pencil className="size-4" /></Button>
                <Button size="icon-sm" variant="ghost" aria-label="Delete FAQ" onClick={() => remove(f)}><Trash2 className="size-4" /></Button>
              </div>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
