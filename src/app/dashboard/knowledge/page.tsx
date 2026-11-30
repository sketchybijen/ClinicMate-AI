import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { KnowledgeCentre } from "@/components/knowledge/knowledge-centre";

export const metadata = { title: "Knowledge Centre" };
export const dynamic = "force-dynamic";

export default async function KnowledgeCentrePage() {
  try { await requirePracticeContext(); } catch { redirect("/login"); }
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Knowledge Centre</h1>
        <p className="text-sm text-muted-foreground">Everything your AI receptionist knows about your practice. Changes are saved as drafts and only reach patients when you publish.</p>
      </div>
      <KnowledgeCentre />
    </div>
  );
}
