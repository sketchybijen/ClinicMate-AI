import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export const STATUS_LABELS: Record<string, string> = { enquiry: "Enquiry", active: "Active", inactive: "Inactive", archived: "Archived" };
export const SOURCE_LABELS: Record<string, string> = { whatsapp: "WhatsApp", manual: "Added by staff", csv_import: "File import", pms_sync: "Practice system sync" };

export function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "active" ? "bg-success text-success-foreground hover:bg-success"
    : status === "enquiry" ? "bg-warning text-warning-foreground hover:bg-warning"
    : "";
  return <Badge variant={tone ? "default" : "secondary"} className={tone}>{STATUS_LABELS[status] ?? status}</Badge>;
}

export function OptedOutBadge() {
  return <Badge variant="destructive">Opted out of messages</Badge>;
}

/**
 * One labelled control.
 *
 * `required` marks the field with an asterisk and sets aria-required; `error` turns the control red
 * and prints the reason underneath it, wired up with aria-describedby so a screen reader reads the
 * message as part of the field rather than leaving it stranded at the foot of the form.
 *
 * The aria attributes are applied by cloning the child, which covers both host elements
 * (<select>, <textarea>) and our own controls, since Input and Textarea spread their props. A child
 * that ignores unknown props simply keeps the visual treatment from the wrapper.
 */
export function Field({ label, htmlFor, hint, error, required, children, className }: {
  label: string; htmlFor: string; hint?: string; error?: string; required?: boolean; children: React.ReactNode; className?: string;
}) {
  const errorId = `${htmlFor}-error`;
  const hintId = hint ? `${htmlFor}-hint` : undefined;
  const describedBy = [error ? errorId : null, hintId].filter(Boolean).join(" ") || undefined;

  const control = React.isValidElement(children)
    ? React.cloneElement(children as React.ReactElement<Record<string, unknown>>, {
        ...(error ? { "aria-invalid": true } : {}),
        ...(required ? { "aria-required": true } : {}),
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
      })
    : children;

  return (
    <div
      className={cn(
        "space-y-1.5",
        // Covers controls that do not spread props onto their input (a picker, say): the wrapper
        // still shows the field as failing.
        error && "[&_input]:border-destructive [&_select]:border-destructive [&_textarea]:border-destructive",
        className,
      )}
    >
      <Label htmlFor={htmlFor}>
        {label}
        {required && (
          <>
            <span aria-hidden="true" className={cn("ml-0.5", error ? "text-destructive" : "text-muted-foreground")}>*</span>
            <span className="sr-only"> (required)</span>
          </>
        )}
      </Label>
      {control}
      {error && <p id={errorId} className="text-xs font-medium text-destructive">{error}</p>}
      {hint && <p id={hintId} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null;
}

export const humanise = (v: string) => v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
