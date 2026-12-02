import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { CalendarView } from "@/components/calendar/calendar-view";
import { notesTemplateFor } from "@/lib/appointments/notes-template";

export const metadata = { title: "Calendar" };
export const dynamic = "force-dynamic";

export default async function CalendarPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "appointments.view" }); } catch { redirect("/dashboard"); }

  /*
   * Fetched here rather than in the browser so the booking form has it at first render. That is
   * what keeps the promise in the backlog: the template can never arrive mid-form and overwrite
   * what somebody has started typing, because it is already there before the form opens.
   */
  const { data: settings, error } = await ctx.supabase
    .from("practice_settings")
    .select("appointment_notes_template")
    .eq("practice_id", ctx.practiceId)
    .maybeSingle();
  if (error) throw error;
  const notesTemplate = notesTemplateFor(settings?.appointment_notes_template);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Calendar</h1>
        <p className="text-sm text-muted-foreground">The appointment book. Keep notes administrative; clinical details belong in your practice system.</p>
      </div>
      <CalendarView canManage={can(ctx, "appointments.manage")} notesTemplate={notesTemplate} />
    </div>
  );
}
