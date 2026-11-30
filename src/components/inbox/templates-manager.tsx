"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { TemplateDto } from "@/lib/inbox/dto";
import { TEMPLATE_PLACEHOLDERS, unknownPlaceholders } from "@/lib/inbox/templates";
import { api, errorText, inputClass, textareaClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";

interface Draft { name: string; channel: TemplateDto["channel"]; category: TemplateDto["category"]; subject: string; body: string; whatsappTemplateName: string; isActive: boolean }
const EMPTY: Draft = { name: "", channel: "any", category: "administrative", subject: "", body: "", whatsappTemplateName: "", isActive: true };
const CHANNEL_LABEL = { any: "WhatsApp and email", whatsapp: "WhatsApp", email: "Email" } as const;

export function TemplatesManager({ templates, canEdit }: { templates: TemplateDto[]; canEdit: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [deleting, setDeleting] = useState<TemplateDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function openNew() { setError(null); setEditing({ id: null, draft: EMPTY }); }
  function openEdit(t: TemplateDto) {
    setError(null);
    setEditing({ id: t.id, draft: { name: t.name, channel: t.channel, category: t.category, subject: t.subject ?? "", body: t.body, whatsappTemplateName: t.whatsappTemplateName ?? "", isActive: t.isActive } });
  }
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, [k]: v } } : e));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const d = editing.draft;
    setBusy(true); setError(null);
    const payload = { name: d.name, channel: d.channel, category: d.category, subject: d.subject.trim() || null, body: d.body, whatsappTemplateName: d.whatsappTemplateName.trim() || null, isActive: d.isActive };
    const res = editing.id ? await api("PATCH", `/api/templates/${editing.id}`, payload) : await api("POST", "/api/templates", payload);
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success(editing.id ? "Template saved" : "Template created");
    setEditing(null);
    router.refresh();
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    const res = await api("DELETE", `/api/templates/${deleting.id}`);
    setBusy(false);
    if (!res.ok) { toast.error(errorText(res)); return; }
    toast.success("Template deleted");
    setDeleting(null);
    router.refresh();
  }

  const d = editing?.draft;
  const unknown = d ? unknownPlaceholders(`${d.subject} ${d.body}`) : [];

  return (
    <div className="space-y-4">
      {canEdit ? <Button size="sm" onClick={openNew}>New template</Button> : <p className="text-sm text-muted-foreground">Only practice managers can change templates.</p>}
      <Card>
        <CardContent className="p-0">
          {templates.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-muted-foreground">No templates yet.</p>
          ) : (
            <ul className="divide-y">
              {templates.map((t) => (
                <li key={t.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 space-y-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {t.name}
                      <Badge variant="secondary">{CHANNEL_LABEL[t.channel]}</Badge>
                      {t.category === "marketing" && <Badge variant="outline">Marketing</Badge>}
                      {!t.isActive && <Badge variant="outline">Inactive</Badge>}
                    </p>
                    <p className="line-clamp-2 whitespace-pre-wrap text-sm text-muted-foreground">{t.body}</p>
                  </div>
                  {canEdit && (
                    <div className="flex gap-2">
                      <Button size="xs" variant="outline" onClick={() => openEdit(t)}>Edit</Button>
                      <Button size="xs" variant="outline" onClick={() => setDeleting(t)}>Delete</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={editing !== null} onOpenChange={(o) => { if (!o) setEditing(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Edit template" : "New template"}</DialogTitle>
            <DialogDescription>Wording the practice team can insert into a reply.</DialogDescription>
          </DialogHeader>
          {d && (
            <form onSubmit={save} className="space-y-3">
              <Field label="Name" htmlFor="tpl-name"><Input id="tpl-name" required maxLength={120} value={d.name} onChange={(e) => set("name", e.target.value)} /></Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Channel" htmlFor="tpl-channel">
                  <select id="tpl-channel" className={inputClass} value={d.channel} onChange={(e) => set("channel", e.target.value as Draft["channel"])}>
                    <option value="any">WhatsApp and email</option><option value="whatsapp">WhatsApp only</option><option value="email">Email only</option>
                  </select>
                </Field>
                <Field label="Category" htmlFor="tpl-cat">
                  <select id="tpl-cat" className={inputClass} value={d.category} onChange={(e) => set("category", e.target.value as Draft["category"])}>
                    <option value="administrative">Administrative</option><option value="marketing">Marketing</option>
                  </select>
                </Field>
              </div>
              <p className="text-xs text-muted-foreground">Administrative templates are things like appointment reminders and forms. Marketing templates can only be sent to patients who have given marketing consent for that channel. A &quot;Reply STOP&quot; line is added automatically.</p>
              {d.channel !== "whatsapp" && (
                <Field label="Email subject" htmlFor="tpl-subject"><Input id="tpl-subject" maxLength={200} value={d.subject} onChange={(e) => set("subject", e.target.value)} /></Field>
              )}
              <Field label="Message" htmlFor="tpl-body" hint={`Placeholders you can use: ${TEMPLATE_PLACEHOLDERS.map((p) => `{{${p}}}`).join(", ")}. They are filled in from the patient and practice when inserted.`}>
                <textarea id="tpl-body" required maxLength={4096} className={textareaClass} value={d.body} onChange={(e) => set("body", e.target.value)} />
              </Field>
              {unknown.length > 0 && <p role="status" className="text-xs text-destructive">Unknown placeholders will not be filled in: {unknown.map((u) => `{{${u}}}`).join(", ")}</p>}
              {d.channel !== "email" && (
                <Field label="WhatsApp template name" htmlFor="tpl-wa" hint="WhatsApp needs a Meta-approved template to message outside 24 hours; approval status is shown here once template submission is built.">
                  <Input id="tpl-wa" maxLength={120} value={d.whatsappTemplateName} onChange={(e) => set("whatsappTemplateName", e.target.value)} />
                </Field>
              )}
              <div className="flex items-center gap-2">
                <Switch id="tpl-active" checked={d.isActive} onCheckedChange={(v) => set("isActive", v)} />
                <label htmlFor="tpl-active" className="text-sm">Active (available in the inbox)</label>
              </div>
              <FormError message={error} />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
                <Button type="submit" disabled={busy}>Save template</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={deleting !== null} onOpenChange={(o) => { if (!o) setDeleting(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete this template?</DialogTitle>
            <DialogDescription>&quot;{deleting?.name}&quot; will be removed. Messages already sent are not affected.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="destructive" disabled={busy} onClick={remove}>Delete</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
