import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { CalendarView } from "@/components/calendar/calendar-view";

export const metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

export default async function CalendarPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "appointments.view" }); } catch { redirect("/dashboard"); }
  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Calendar</h1>
        <p className="text-sm text-muted-foreground">The appointment book. Keep notes administrative; clinical details belong in your practice system.</p>
      </div>
      <CalendarView canManage={can(ctx, "appointments.manage")} />
    </div>
  );
}
