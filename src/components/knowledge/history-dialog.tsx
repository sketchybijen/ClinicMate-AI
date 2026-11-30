"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { VersionDto } from "@/lib/knowledge/dto";
import { api, errorText, formatWhen } from "./api";

/** A one-line summary and an excerpt of what a version contained (works for items, services and locations). */
function summarise(s: Record<string, unknown>): { title: string; excerpt: string } {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const title = text(s.title) || text(s.name) || "Version";
  let excerpt = text(s.body) || text(s.description);
  if (!excerpt && "address_line1" in s) excerpt = [s.address_line1, s.city, s.postcode, s.phone].map(text).filter(Boolean).join(", ");
  if (!excerpt && typeof s.price_cents === "number") excerpt = `${s.price_is_from ? "From " : ""}£${(s.price_cents / 100).toFixed(2)}`;
  return { title, excerpt: excerpt.length > 280 ? `${excerpt.slice(0, 280)}…` : excerpt };
}

/**
 * Version history. Every publish writes a snapshot. "Restore as draft" copies an old version into the
 * draft: nothing changes for patients until you publish.
 */
export function HistoryDialog({ open, onOpenChange, title, baseUrl, canRestore }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string; baseUrl: string; canRestore: boolean;
}) {
  const router = useRouter();
  const [versions, setVersions] = useState<VersionDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      const r = await api<VersionDto[] | { versions: VersionDto[] }>("GET", `${baseUrl}/history`);
      if (cancelled) return;
      if (r.ok) { setVersions(Array.isArray(r.data) ? r.data : r.data?.versions ?? []); setError(null); } else setError(errorText(r));
    })();
    return () => { cancelled = true; };
  }, [open, baseUrl]);

  async function restore(versionNo: number) {
    if (!window.confirm(`Restore version ${versionNo} as a draft? Patients keep seeing the published version until you publish.`)) return;
    setBusy(versionNo);
    const r = await api("POST", `${baseUrl}/restore`, { versionNo });
    setBusy(null);
    if (!r.ok) { toast.error(errorText(r)); return; }
    toast.success(`Version ${versionNo} restored as a draft. Publish to make it live.`);
    onOpenChange(false);
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>History: {title}</DialogTitle>
          <DialogDescription>Each time this was published, a version was kept. You can bring an older version back as a draft.</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!error && versions === null && <p className="text-sm text-muted-foreground">Loading…</p>}
        {versions?.length === 0 && <p className="text-sm text-muted-foreground">No published versions yet.</p>}
        <ol className="space-y-3">
          {versions?.map((v) => {
            const { title: t, excerpt } = summarise(v.snapshot ?? {});
            return (
              <li key={v.versionNo} className="rounded-lg border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium">Version {v.versionNo} · {formatWhen(v.createdAt)}{v.createdByName ? ` · ${v.createdByName}` : ""}</p>
                  {canRestore && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => restore(v.versionNo)}>{busy === v.versionNo ? "Restoring…" : "Restore as draft"}</Button>}
                </div>
                {v.changeNote && <p className="mt-1 text-xs text-muted-foreground">Note: {v.changeNote}</p>}
                <p className="mt-2 font-medium">{t}</p>
                {excerpt && <p className="mt-0.5 whitespace-pre-wrap text-muted-foreground">{excerpt}</p>}
              </li>
            );
          })}
        </ol>
      </DialogContent>
    </Dialog>
  );
}
