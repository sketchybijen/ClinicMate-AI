import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { listTeam } from "@/lib/database/patients";
import { AutomationSettings } from "@/components/automations/automation-settings";

export const metadata = { title: "Automations" };
export const dynamic = "force-dynamic";

export default async function AutomationsPage() {
  let ctx;
  try { ctx = await requirePracticeContext(); } catch { redirect("/login"); }
  const team = await listTeam(ctx.supabase, ctx.practiceId, ctx.organisationId);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href="/dashboard/settings" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Automations</h1>
        <p className="text-sm text-muted-foreground">Follow-up rules that remind your team when someone is waiting.</p>
      </div>
      <AutomationSettings team={team} canEdit={can(ctx, "automations.manage")} />
    </div>
  );
}
