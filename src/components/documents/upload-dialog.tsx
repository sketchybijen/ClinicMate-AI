"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { api, errorText, inputClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { CATEGORY_LABELS, DOCUMENT_CATEGORIES, isClinicalCategory } from "@/lib/validation/documents";
import { ACCEPT, ACCEPTED_TYPES, MAX_BYTES, formatSize, type DocumentDto } from "./helpers";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null = practice-wide document. */
  patientId: string | null;
  canClinical: boolean;
  onUploaded: (doc: DocumentDto) => void;
}

export function UploadDialog({ open, onOpenChange, patientId, canClinical, onUploaded }: Props) {
  const categories: readonly (typeof DOCUMENT_CATEGORIES)[number][] = patientId
    ? DOCUMENT_CATEGORIES.filter((c) => c !== "practice_document" && (canClinical || !isClinicalCategory(c)))
    : ["practice_document"];
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<string>(categories[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() { setFile(null); setTitle(""); setError(null); setCategory(categories[0]); }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) { setError("Choose a file to upload."); return; }
    if (!ACCEPTED_TYPES.includes(file.type)) { setError("That kind of file cannot be uploaded. Use PDF, JPEG, PNG, WebP, TIFF, HEIC or plain text."); return; }
    if (file.size < 1) { setError("That file is empty."); return; }
    if (file.size > MAX_BYTES) { setError(`That file is ${formatSize(file.size)}. The limit is 25 MB.`); return; }
    if (!title.trim()) { setError("Enter a title."); return; }
    setBusy(true); setError(null);
    const url = await api<{ documentId: string; uploadUrl: string }>("POST", "/api/documents/upload-url", {
      patientId, category, title: title.trim(), fileName: file.name, mimeType: file.type, sizeBytes: file.size,
    });
    if (!url.ok) { setBusy(false); setError(errorText(url)); return; }
    let putOk = false;
    try {
      const put = await fetch(url.data.uploadUrl, { method: "PUT", body: file, headers: { "content-type": file.type } });
      putOk = put.ok;
    } catch { putOk = false; }
    if (!putOk) { setBusy(false); setError("The file could not be uploaded. Nothing was saved. Please try again."); return; }
    const done = await api<DocumentDto>("POST", `/api/documents/${url.data.documentId}/confirm`);
    setBusy(false);
    if (!done.ok) { setError(errorText(done)); return; }
    toast.success("Document uploaded");
    onUploaded(done.data);
    reset();
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) { if (!o) reset(); onOpenChange(o); } }}>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Upload a document</DialogTitle>
            <DialogDescription>PDF, images or plain text, up to 25 MB.</DialogDescription>
          </DialogHeader>
          <Field label="File" htmlFor="doc-file">
            <Input id="doc-file" type="file" accept={ACCEPT} disabled={busy} onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ""));
            }} />
          </Field>
          <Field label="Title" htmlFor="doc-title">
            <Input id="doc-title" value={title} maxLength={200} disabled={busy} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Category" htmlFor="doc-category">
            <select id="doc-category" className={inputClass} value={category} disabled={busy || categories.length === 1} onChange={(e) => setCategory(e.target.value)}>
              {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </Field>
          <FormError message={error} />
          {busy && <p role="status" className="text-sm text-muted-foreground">Uploading...</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Uploading..." : "Upload"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
