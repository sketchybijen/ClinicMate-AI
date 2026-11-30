import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { TestAiChat } from "@/components/knowledge/test-ai-chat";

export const metadata = { title: "Test your AI receptionist" };
export const dynamic = "force-dynamic";

export default async function TestAiPage() {
  try { await requirePracticeContext({ permission: "knowledge.edit" }); } catch { redirect("/dashboard/knowledge"); }
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <Link href="/dashboard/knowledge" className="text-sm text-muted-foreground hover:text-foreground">&larr; Knowledge Centre</Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Test your AI receptionist</h1>
        <p className="text-sm text-muted-foreground">Chat as a patient to see how your receptionist answers, which of your information it uses, and when it would hand over to your team.</p>
      </div>
      <TestAiChat />
    </div>
  );
}
