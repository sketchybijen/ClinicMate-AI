import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { listTasks, listTeam } from "@/lib/database/patients";
import { taskListQuery } from "@/lib/validation/patients";
import { TaskList } from "@/components/tasks/task-list";
import { cn } from "@/lib/utils";

export const metadata = { title: "Tasks" };
export const dynamic = "force-dynamic";

const STATUS = [["open", "Open"], ["done", "Done"]] as const;
const WHO = [["", "Everyone"], ["me", "Mine"], ["unassigned", "Unassigned"]] as const;

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "patients.view" }); } catch { redirect("/dashboard"); }
  const raw = await searchParams;
  const parsed = taskListQuery.safeParse({ status: raw.status === "done" ? "done" : "open", assignedTo: raw.who || undefined, limit: 100, offset: 0 });
  const q = parsed.success ? parsed.data : { status: "open" as const, assignedTo: undefined, limit: 100, offset: 0, patientId: undefined };

  const [tasks, team, practitioners] = await Promise.all([
    listTasks(ctx.supabase, ctx.practiceId, ctx.user.id, { status: q.status, assignedTo: q.assignedTo, limit: q.limit, offset: 0 }),
    listTeam(ctx.supabase, ctx.practiceId, ctx.organisationId),
    // Only active diaries: assigning work to a retired one hides it from everybody.
    ctx.supabase.from("practitioners").select("id, display_name")
      .eq("practice_id", ctx.practiceId).eq("is_active", true).order("display_name")
      .overrideTypes<{ id: string; display_name: string }[]>(),
  ]);
  if (practitioners.error) throw practitioners.error;

  const href = (status: string, who: string) => {
    const p = new URLSearchParams();
    if (status !== "open") p.set("status", status);
    if (who) p.set("who", who);
    const s = p.toString();
    return `/dashboard/tasks${s ? `?${s}` : ""}`;
  };
  const who = q.assignedTo === "me" || q.assignedTo === "unassigned" ? q.assignedTo : "";
  const pill = (active: boolean) => cn("rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted", active && "bg-muted text-foreground");

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
        <p className="text-sm text-muted-foreground">Follow-ups for the team: handovers from the assistant, appointment requests and anything you add.</p>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <nav aria-label="Task status" className="flex gap-1">{STATUS.map(([k, l]) => <Link key={k} href={href(k, who)} className={pill(q.status === k)} aria-current={q.status === k ? "page" : undefined}>{l}</Link>)}</nav>
        <nav aria-label="Assigned to" className="flex gap-1">{WHO.map(([k, l]) => <Link key={k} href={href(q.status, k)} className={pill(who === k)} aria-current={who === k ? "page" : undefined}>{l}</Link>)}</nav>
      </div>
      <TaskList
        tasks={tasks}
        team={team}
        practitioners={(practitioners.data ?? []).map((p) => ({ id: p.id, displayName: p.display_name }))}
        canEdit={can(ctx, "patients.edit")}
        userId={ctx.user.id}
      />
    </div>
  );
}
