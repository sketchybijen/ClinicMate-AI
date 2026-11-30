import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { getEmailAccount } from "@/lib/database/inbox";
import { EmailSettingsForm } from "@/components/inbox/email-settings-form";

export const metadata = { title: "Email settings" };
export const dynamic = "force-dynamic";

export default async function EmailSettingsPage() {
  let ctx;
  try { ctx = await requirePracticeContext(); } catch { redirect("/login"); }
  const account = await getEmailAccount(ctx.supabase, ctx.practiceId);
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href="/dashboard/settings" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Email</h1>
        <p className="text-sm text-muted-foreground">The address the practice sends email from, and where patient replies arrive.</p>
      </div>
      <EmailSettingsForm account={account} canEdit={can(ctx, "integrations.manage")} />
    </div>
  );
}
