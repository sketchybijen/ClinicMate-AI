import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { TestAiChat } from "@/components/knowledge/test-ai-chat";

export const metadata = { title: "Test your assistant" };
export const dynamic = "force-dynamic";

export default async function TestAiPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "knowledge.edit" }); } catch { redirect("/dashboard/knowledge"); }

  // Locations the assistant could be answering for (RLS lists only this practice's).
  const { data } = await ctx.supabase.from("locations").select("id, name, is_primary").eq("practice_id", ctx.practiceId).eq("is_active", true).order("is_primary", { ascending: false }).order("name");
  const locations = (data ?? []).map((l: { id: string; name: string; is_primary: boolean }) => ({ id: l.id, name: l.name, isPrimary: l.is_primary }));

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <Link href="/dashboard/knowledge" className="text-sm text-muted-foreground hover:text-foreground">&larr; Knowledge Centre</Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Test your assistant</h1>
        <p className="text-sm text-muted-foreground">Chat as a patient to see how your assistant answers, which of your information it uses, what it leaves out and why, and when it would hand over to your team.</p>
      </div>
      <TestAiChat locations={locations} />
    </div>
  );
}
