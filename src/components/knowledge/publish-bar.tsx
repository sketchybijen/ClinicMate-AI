"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, FlaskConical, Rocket, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, errorText, formatWhen, type KnowledgeData } from "./api";

/**
 * Draft and published state in one place. Customers are only ever answered from published
 * information; this bar shows what is waiting, what would block publishing, and lets the owner
 * publish or discard everything in one step.
 */
export function PublishBar({ data, refresh }: { data: KnowledgeData; refresh: () => void }) {
  const [busy, setBusy] = useState<"publish" | "discard" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { publish, validation, canEdit } = data;
  const pending = publish.pending;

  async function doPublish() {
    setBusy("publish"); setProblem(null);
    const r = await api<{ version: number }>("POST", "/api/knowledge/publish");
    setBusy(null);
    if (!r.ok) { setProblem(errorText(r)); return; }
    toast.success("Published. Your AI receptionist is now using this information.");
    refresh();
  }

  async function doDiscard() {
    if (!window.confirm("Discard all unpublished changes? Brand-new items you haven't published yet will be removed. Published information is not affected.")) return;
    setBusy("discard"); setProblem(null);
    const r = await api("POST", "/api/knowledge/discard");
    setBusy(null);
    if (!r.ok) { setProblem(errorText(r)); return; }
    toast.success("Unpublished changes discarded");
    refresh();
  }

  const parts = [
    pending.services && `${pending.services} service${pending.services === 1 ? "" : "s"}`,
    pending.faqs && `${pending.faqs} FAQ${pending.faqs === 1 ? "" : "s"}`,
    pending.entries && `${pending.entries} custom item${pending.entries === 1 ? "" : "s"}`,
    pending.businessAndPolicies && "business details or policies",
  ].filter(Boolean).join(", ");

  return (
    <div className={`sticky top-0 z-10 rounded-2xl border p-4 shadow-sm ${pending.total > 0 ? "border-warning-foreground/30 bg-warning" : "bg-card"}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          {pending.total > 0 ? (
            <>
              <p className="flex items-center gap-2 font-medium text-warning-foreground"><AlertTriangle className="size-4" /> Unpublished changes: {parts}</p>
              <p className="text-sm text-warning-foreground/90">Your AI receptionist is still using the last published version. Publish to make these changes live.</p>
            </>
          ) : (
            <>
              <p className="flex items-center gap-2 font-medium"><CheckCircle2 className="size-4 text-success-foreground" /> Everything is published</p>
              <p className="text-sm text-muted-foreground">{publish.version > 0 ? `Version ${publish.version}, published ${formatWhen(publish.publishedAt)}.` : "Your existing information is live."} Last edited {formatWhen(publish.lastUpdatedAt)}.</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/dashboard/knowledge/test" className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-medium hover:bg-muted">
            <FlaskConical className="size-4" /> Test your AI
          </Link>
          {canEdit && pending.total > 0 && (
            <>
              <Button variant="outline" size="sm" onClick={doDiscard} disabled={busy !== null}><Undo2 className="size-4" /> {busy === "discard" ? "Discarding…" : "Discard changes"}</Button>
              <Button size="sm" onClick={doPublish} disabled={busy !== null || !validation.canPublish}><Rocket className="size-4" /> {busy === "publish" ? "Publishing…" : "Publish changes"}</Button>
            </>
          )}
        </div>
      </div>

      {pending.total > 0 && validation.errors.length > 0 && (
        <div role="alert" className="mt-3 rounded-lg border border-destructive/30 bg-background p-3 text-sm">
          <p className="font-medium text-destructive">Fix these before publishing</p>
          <ul className="mt-1 list-disc pl-5 text-destructive">{validation.errors.map((e, i) => <li key={i}>{e.label}: {e.message}</li>)}</ul>
        </div>
      )}
      {validation.warnings.length > 0 && (
        <details className="mt-3 rounded-lg border bg-background p-3 text-sm">
          <summary className="cursor-pointer font-medium">{validation.warnings.length} suggestion{validation.warnings.length === 1 ? "" : "s"} to make your AI more helpful</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">{validation.warnings.map((w, i) => <li key={i}><span className="text-foreground">{w.label}:</span> {w.message}</li>)}</ul>
        </details>
      )}
      {problem && <p role="alert" className="mt-3 text-sm text-destructive">{problem}</p>}
    </div>
  );
}
