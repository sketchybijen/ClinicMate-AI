import { Badge } from "@/components/ui/badge";
import type { ConnectionTone } from "@/lib/whatsapp/status";

const TONES: Record<ConnectionTone, string> = {
  success: "bg-success text-success-foreground hover:bg-success",
  warning: "bg-warning text-warning-foreground hover:bg-warning",
  danger: "bg-destructive/10 text-destructive hover:bg-destructive/10",
  neutral: "bg-muted text-muted-foreground hover:bg-muted",
};

export function ConnectionBadge({ label, tone }: { label: string; tone: ConnectionTone }) {
  return <Badge className={TONES[tone]}>{label}</Badge>;
}
