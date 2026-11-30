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

export function Field({ label, htmlFor, hint, children, className }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  return message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null;
}

export const humanise = (v: string) => v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
