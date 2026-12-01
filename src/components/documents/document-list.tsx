"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorText, formatDate, inputClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { CATEGORY_LABELS, DOCUMENT_CATEGORIES, isClinicalCategory, type DocumentCategory } from "@/lib/validation/documents";
import { formatSize, type DocumentDto } from "./helpers";
import { UploadDialog } from "./upload-dialog";

interface Props {
  /** Set on a patient profile: lists only that patient's documents and uploads for them. */
  patientId?: string;
  canUpload: boolean;
  canClinical: boolean;
  compact?: boolean;
}

const label = (c: string) => CATEGORY_LABELS[c as DocumentCategory] ?? c;

export function DocumentList({ patientId, canUpload, canClinical, compact = false }: Props) {
  const [scope, setScope] = useState<"practice" | "patient">("practice");
  const [category, setCategory] = useState("");
  const [items, setItems] = useState<DocumentDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [renaming, setRenaming] = useState<DocumentDto | null>(null);
  const [deleting, setDeleting] = useState<DocumentDto | null>(null);
  const [reload, setReload] = useState(0);

  const categories = DOCUMENT_CATEGORIES.filter((c) => canClinical || !isClinicalCategory(c));

  useEffect(() => {
    let live = true;
    const q = new URLSearchParams({ limit: "100" });
    if (patientId) { q.set("patientId", patientId); q.set("scope", "patient"); }
    else q.set("scope", scope);
    if (category) q.set("category", category);
    api<DocumentDto[]>("GET", `/api/documents?${q}`).then((res) => {
      if (!live) return;
      if (res.ok) { setItems(res.data ?? []); setError(null); } else { setItems([]); setError(errorText(res)); }
    });
    return () => { live = false; };
  }, [patientId, scope, category, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);

  async function open(doc: DocumentDto) {
    // Open the tab inside the click so popup blockers allow it; the link is never stored or rendered.
    const tab = window.open("", "_blank");
    const res = await api<{ url: string }>("GET", `/api/documents/${doc.id}/download`);
    if (!res.ok) { tab?.close(); toast.error(errorText(res)); return; }
    if (tab) { tab.opener = null; tab.location.href = res.data.url; } else window.open(res.data.url, "_blank", "noopener");
  }

  const filterId = `doc-filter-${patientId ?? "all"}`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          {!patientId && (
            <div role="group" aria-label="Which documents to show" className="flex gap-1">
              <Button type="button" size="sm" variant={scope === "practice" ? "default" : "outline"} aria-pressed={scope === "practice"} onClick={() => { setItems(null); setScope("practice"); }}>Practice documents</Button>
              <Button type="button" size="sm" variant={scope === "patient" ? "default" : "outline"} aria-pressed={scope === "patient"} onClick={() => { setItems(null); setScope("patient"); }}>Patient documents</Button>
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor={filterId} className="block text-xs text-muted-foreground">Category</label>
            <select id={filterId} className={`${inputClass} w-auto`} value={category} onChange={(e) => { setItems(null); setCategory(e.target.value); }}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </div>
        </div>
        {canUpload && (patientId || scope === "practice") && (
          <Button type="button" size="sm" onClick={() => setUploadOpen(true)}><Upload className="size-4" /> Upload</Button>
        )}
      </div>

      <FormError message={error} />
      {!items && <p role="status" className="text-sm text-muted-foreground">Loading documents...</p>}
      {items && items.length === 0 && !error && <p className="text-sm text-muted-foreground">No documents found.</p>}
      <ul className="divide-y">
        {items?.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
            <div className="min-w-0 space-y-0.5">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                <span className="break-words">{d.title}</span>
                {d.isClinical && <Badge variant="secondary">Clinical</Badge>}
              </p>
              <p className="text-muted-foreground">
                {label(d.category)} · {formatSize(d.sizeBytes)} · {formatDate(d.createdAt)}
                {d.uploadedByName ? ` · Uploaded by ${d.uploadedByName}` : ""}
              </p>
              {!compact && d.patientId && (
                <p><Link href={`/dashboard/patients/${d.patientId}`} className="underline underline-offset-4">{d.patientName ?? "Patient"}</Link></p>
              )}
            </div>
            <div className="flex gap-1">
              <Button type="button" size="sm" variant="outline" onClick={() => open(d)}>Open<span className="sr-only"> {d.title}</span></Button>
              {canUpload && !compact && <Button type="button" size="sm" variant="outline" onClick={() => setRenaming(d)}>Rename<span className="sr-only"> {d.title}</span></Button>}
              {canUpload && <Button type="button" size="sm" variant="outline" onClick={() => setDeleting(d)}>Delete<span className="sr-only"> {d.title}</span></Button>}
            </div>
          </li>
        ))}
      </ul>

      {canUpload && (
        <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} patientId={patientId ?? null} canClinical={canClinical} onUploaded={refresh} />
      )}
      {renaming && <RenameDialog doc={renaming} onClose={() => setRenaming(null)} onDone={refresh} />}
      {deleting && <DeleteDialog doc={deleting} onClose={() => setDeleting(null)} onDone={refresh} />}
    </div>
  );
}

function RenameDialog({ doc, onClose, onDone }: { doc: DocumentDto; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(doc.title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) { setError("Enter a title."); return; }
    setBusy(true); setError(null);
    const res = await api("PATCH", `/api/documents/${doc.id}`, { title: title.trim() });
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success("Document renamed");
    onDone(); onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form onSubmit={save} className="space-y-4">
          <DialogHeader><DialogTitle>Rename document</DialogTitle><DialogDescription>{doc.fileName}</DialogDescription></DialogHeader>
          <Field label="Title" htmlFor="doc-rename"><Input id="doc-rename" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteDialog({ doc, onClose, onDone }: { doc: DocumentDto; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const res = await api("DELETE", `/api/documents/${doc.id}`, { reason: reason.trim() || null });
    setBusy(false);
    if (!res.ok) { setError(errorText(res)); return; }
    toast.success("Document deleted");
    onDone(); onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent>
        <form onSubmit={remove} className="space-y-4">
          <DialogHeader><DialogTitle>Delete document</DialogTitle><DialogDescription>Delete &quot;{doc.title}&quot;? This is recorded in the audit log.</DialogDescription></DialogHeader>
          <Field label="Reason (optional)" htmlFor="doc-reason"><Input id="doc-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} /></Field>
          <FormError message={error} />
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="destructive" disabled={busy}>{busy ? "Deleting..." : "Delete document"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
