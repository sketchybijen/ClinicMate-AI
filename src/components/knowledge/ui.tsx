"use client";

import { CheckCircle2, CircleSlash, Stethoscope } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { AssistantUse, KnowledgeScope, KnowledgeStatus } from "@/lib/knowledge/dto";
import { REASON_LABELS } from "@/lib/knowledge/resolve";

/** Small shared pieces used by every Knowledge Centre section. */
export function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function SectionNote({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

export const textareaClass = "min-h-24 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
export const selectClass = "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";

export function FormErrors({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null;
}

export function ScopeBadge({ scope, locationName }: { scope: KnowledgeScope; locationName?: string | null }) {
  if (scope === "organisation") return <Badge variant="outline">Shared with all practices</Badge>;
  if (scope === "location") return <Badge variant="outline">Location: {locationName ?? "one site"}</Badge>;
  return <Badge variant="outline">This practice</Badge>;
}

export function StatusBadge({ status, versionNo, hasPending }: { status: KnowledgeStatus; versionNo: number; hasPending: boolean }) {
  return (
    <>
      {status === "draft" && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Draft</Badge>}
      {status === "published" && <Badge className="bg-success text-success-foreground hover:bg-success">Published{versionNo > 0 ? ` v${versionNo}` : ""}</Badge>}
      {status === "archived" && <Badge variant="secondary">Archived</Badge>}
      {hasPending && status !== "draft" && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Pending changes</Badge>}
    </>
  );
}

/** "The assistant is using this", or the plain-language reason it is not. */
export function AssistantLine({ use }: { use: AssistantUse }) {
  return use.using ? (
    <p className="flex items-center gap-1.5 text-xs text-success-foreground"><CheckCircle2 className="size-3.5" /> The assistant is using this</p>
  ) : (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><CircleSlash className="size-3.5" /> The assistant is not using this: {REASON_LABELS[use.reason]}</p>
  );
}

export function ClinicalBadge({ needsReview, reviewedOn, reviewedBy }: { needsReview: boolean; reviewedOn: string | null; reviewedBy: string | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="secondary" className="gap-1"><Stethoscope className="size-3" /> Clinical wording: quoted exactly</Badge>
      {needsReview
        ? <Badge className="bg-warning text-warning-foreground hover:bg-warning">Not used until a clinician has reviewed it</Badge>
        : reviewedOn && <Badge variant="outline">Reviewed {reviewedBy ? `by ${reviewedBy} ` : ""}on {new Date(`${reviewedOn}T12:00:00Z`).toLocaleDateString("en-GB")}</Badge>}
    </span>
  );
}

export const QUOTE_ONLY_NOTE = "This is clinical wording. The assistant repeats it exactly and adds nothing. It will not use it until a dentist has reviewed it, and changing it means it must be reviewed again.";
