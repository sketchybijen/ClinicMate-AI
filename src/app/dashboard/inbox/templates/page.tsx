import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { listTemplates } from "@/lib/database/inbox";
import { TemplatesManager } from "@/components/inbox/templates-manager";

export const metadata = { title: "Message templates" };
export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "conversations.view" }); } catch { redirect("/dashboard"); }
  const templates = await listTemplates(ctx.supabase, ctx.practiceId);
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <Link href="/dashboard/inbox" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Inbox</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Message templates</h1>
        <p className="text-sm text-muted-foreground">Saved wording the practice team can insert into a reply.</p>
      </div>
      <TemplatesManager templates={templates} canEdit={can(ctx, "templates.manage")} />
    </div>
  );
}
