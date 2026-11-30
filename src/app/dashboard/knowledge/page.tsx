import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { loadKnowledgeOverview } from "@/lib/database/knowledge";
import type { KnowledgeOverviewDto } from "@/lib/knowledge/dto";
import { KnowledgeCentre } from "@/components/knowledge/knowledge-centre";

export const metadata = { title: "Knowledge Centre" };
export const dynamic = "force-dynamic";

export default async function KnowledgeCentrePage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "knowledge.view" }); } catch { redirect("/login"); }

  let overview: KnowledgeOverviewDto | null = null;
  let failure: string | null = null;
  try {
    overview = await loadKnowledgeOverview(ctx.supabase, { practiceId: ctx.practiceId, organisationId: ctx.organisationId, userId: ctx.user.id });
  } catch (err) {
    failure = err instanceof Error ? err.message : "Unknown error";
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Knowledge Centre</h1>
        <p className="text-sm text-muted-foreground">
          Everything your assistant knows about your practice. Changes are saved as drafts and only reach patients when you publish. The assistant answers administrative questions only: it never gives clinical advice.
        </p>
      </div>
      {overview ? (
        <KnowledgeCentre overview={overview} />
      ) : (
        <div role="alert" className="rounded-xl border border-destructive/30 bg-card p-4 text-sm">
          <p className="font-medium text-destructive">Couldn&apos;t load your Knowledge Centre</p>
          <p className="mt-1 text-muted-foreground">{failure}</p>
          <p className="mt-2 text-muted-foreground">If this is a new setup, make sure the latest database migrations (Knowledge Centre v2) have been applied.</p>
        </div>
      )}
    </div>
  );
}
