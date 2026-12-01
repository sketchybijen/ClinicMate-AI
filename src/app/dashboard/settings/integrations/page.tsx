import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { IntegrationSettings } from "@/components/integrations/integration-settings";

export const metadata = { title: "Other systems" };
export const dynamic = "force-dynamic";

export default async function IntegrationsPage() {
  let ctx;
  try { ctx = await requirePracticeContext(); } catch { redirect("/login"); }
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href="/dashboard/settings" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Other systems</h1>
        <p className="text-sm text-muted-foreground">Bring patients in from your practice management system.</p>
      </div>
      <IntegrationSettings canEdit={can(ctx, "integrations.manage")} />
    </div>
  );
}
