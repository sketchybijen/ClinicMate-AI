import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { PractitionersManager } from "@/components/calendar/practitioners-manager";

export const metadata = { title: "Practitioners" };
export const dynamic = "force-dynamic";

export default async function PractitionersPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "appointments.view" }); } catch { redirect("/dashboard/settings"); }

  const { data: locations, error } = await ctx.supabase
    .from("locations")
    .select("id, name, is_active")
    .eq("practice_id", ctx.practiceId)
    .order("name")
    .overrideTypes<{ id: string; name: string; is_active: boolean }[]>();
  if (error) throw error;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <Link href="/dashboard/settings" className="mb-2 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Settings</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Practitioners</h1>
        <p className="text-sm text-muted-foreground">Whose diaries appear in the calendar, the colour of their appointments, and where they work.</p>
      </div>
      <PractitionersManager
        canManage={can(ctx, "practice.manage")}
        locations={(locations ?? []).map((l) => ({ id: l.id, name: l.name, isActive: l.is_active }))}
      />
    </div>
  );
}
