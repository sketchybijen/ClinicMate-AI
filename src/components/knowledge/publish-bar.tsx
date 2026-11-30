"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, FlaskConical, Rocket, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { KnowledgeOverviewDto } from "@/lib/knowledge/dto";
import { api, errorText, formatWhen } from "./api";

type Scope = "practice" | "organisation";

/**
 * Draft and published state in one place. Patients are only ever answered from published
 * information; this bar shows what is waiting, what would block publishing, and lets you publish
 * or discard it. Group-wide (shared) items are published separately by an organisation owner.
 */
export function PublishBar({ overview }: { overview: KnowledgeOverviewDto }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const { publish, validation, can } = overview;
  const total = publish.pendingPractice + publish.pendingShared;

  async function doPublish(scope: Scope) {
    setBusy(`publish-${scope}`); setProblem(null);
    const r = await api("POST", "/api/knowledge/publish", { scope, ...(note.trim() ? { note: note.trim() } : {}) });
    setBusy(null);
    if (!r.ok) { setProblem(errorText(r)); return; }
    toast.success(scope === "organisation" ? "Shared knowledge published for every practice in your group." : "Published. Your assistant is now using this information.");
    setNote("");
    router.refresh();
  }

  async function doDiscard(scope: Scope) {
    if (!window.confirm("Discard all unpublished changes? Brand-new drafts you haven't published will be removed and restored items go back to the archive. Published information is not affected.")) return;
    setBusy(`discard-${scope}`); setProblem(null);
    const r = await api("POST", "/api/knowledge/discard", { scope });
    setBusy(null);
    if (!r.ok) { setProblem(errorText(r)); return; }
    toast.success("Unpublished changes discarded");
    router.refresh();
  }

  return (
    <div className={`sticky top-0 z-10 rounded-2xl border p-4 shadow-sm ${total > 0 ? "border-warning-foreground/30 bg-warning" : "bg-card"}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          {total > 0 ? (
            <>
              <p className="flex items-center gap-2 font-medium text-warning-foreground"><AlertTriangle className="size-4" />
                Unpublished changes: {publish.pendingPractice} for this practice{publish.pendingShared > 0 ? `, ${publish.pendingShared} shared with the group` : ""}
              </p>
              <p className="text-sm text-warning-foreground/90">Your assistant is still using the last published version. Publish to make changes live.</p>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="size-4 text-success-foreground" /> Everything is published</p>
              <p className="text-sm text-muted-foreground">{publish.version > 0 ? `Version ${publish.version}, published ${formatWhen(publish.publishedAt)}.` : "Your existing information is live."}</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/dashboard/knowledge/test" className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-medium hover:bg-muted">
            <FlaskConical className="size-4" /> Test your AI
          </Link>
          {can.edit && publish.pendingPractice > 0 && (
            <Button variant="outline" size="sm" onClick={() => doDiscard("practice")} disabled={busy !== null}><Undo2 className="size-4" /> {busy === "discard-practice" ? "Discarding…" : "Discard changes"}</Button>
          )}
          {publish.pendingPractice > 0 && (
            <Button size="sm" onClick={() => doPublish("practice")} disabled={busy !== null || !can.publish || !validation.canPublish} title={can.publish ? undefined : "Only a practice manager or owner can publish"}>
              <Rocket className="size-4" /> {busy === "publish-practice" ? "Publishing…" : "Publish changes"}
            </Button>
          )}
          {can.editShared && publish.pendingShared > 0 && (
            <>
              <Button variant="outline" size="sm" onClick={() => doDiscard("organisation")} disabled={busy !== null}><Undo2 className="size-4" /> Discard shared changes</Button>
              <Button size="sm" onClick={() => doPublish("organisation")} disabled={busy !== null}><Rocket className="size-4" /> {busy === "publish-organisation" ? "Publishing…" : "Publish shared changes"}</Button>
            </>
          )}
        </div>
      </div>

      {total > 0 && !can.publish && (
        <p className="mt-2 text-sm text-warning-foreground">You can prepare changes, but only a practice manager or organisation owner can publish them.</p>
      )}
      {total > 0 && can.publish && (
        <div className="mt-3 max-w-xl">
          <label htmlFor="publish-note" className="sr-only">Note about this publish</label>
          <Input id="publish-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="Optional note about this change, shown in the history" className="bg-background" />
        </div>
      )}

      {total > 0 && validation.errors.length > 0 && (
        <div role="alert" className="mt-3 rounded-lg border border-destructive/30 bg-background p-3 text-sm">
          <p className="font-medium text-destructive">Fix these before publishing</p>
          <ul className="mt-1 list-disc pl-5 text-destructive">{validation.errors.map((e, i) => <li key={i}>{e.label}: {e.message}</li>)}</ul>
        </div>
      )}
      {validation.warnings.length > 0 && (
        <details className="mt-3 rounded-lg border bg-background p-3 text-sm">
          <summary className="cursor-pointer font-medium">{validation.warnings.length} suggestion{validation.warnings.length === 1 ? "" : "s"} to make your assistant more helpful</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">{validation.warnings.map((w, i) => <li key={i}><span className="text-foreground">{w.label}:</span> {w.message}</li>)}</ul>
        </details>
      )}
      {publish.recent.length > 0 && (
        <details className="mt-3 rounded-lg border bg-background p-3 text-sm">
          <summary className="cursor-pointer font-medium">Recent publishes</summary>
          <ul className="mt-2 space-y-1 text-muted-foreground">
            {publish.recent.map((p, i) => (
              <li key={i}>Version {p.versionNo} · {formatWhen(p.publishedAt)}{p.byName ? ` · ${p.byName}` : ""}{p.note ? ` · “${p.note}”` : ""}
                {Object.keys(p.counts).length ? ` (${Object.entries(p.counts).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${n} ${k}`).join(", ") || "no content changes"})` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
      {problem && <p role="alert" className="mt-3 text-sm text-destructive">{problem}</p>}
    </div>
  );
}
