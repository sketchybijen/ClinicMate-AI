"use client";

import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { Flags } from "./api";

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

export function StatusBadges({ row, inactive }: { row: Flags; inactive?: boolean }) {
  return (
    <>
      {row.isNew && <Badge className="bg-warning text-warning-foreground hover:bg-warning">New, not published</Badge>}
      {!row.isNew && row.hasPendingChanges && <Badge className="bg-warning text-warning-foreground hover:bg-warning">Unpublished changes</Badge>}
      {inactive && <Badge variant="secondary">Switched off</Badge>}
    </>
  );
}

export function SectionNote({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}

export const textareaClass = "min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60";
export const selectClass = "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export function FormErrors({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null;
}
