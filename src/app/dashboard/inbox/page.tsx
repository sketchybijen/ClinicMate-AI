import { redirect } from "next/navigation";
import { MessagesSquare } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { InboxShell } from "@/components/inbox/inbox-shell";

export const metadata = { title: "Inbox" };
export const dynamic = "force-dynamic";

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "conversations.view" }); } catch { redirect("/dashboard"); }
  const params = await searchParams;
  return (
    <InboxShell ctx={ctx} params={params}>
      <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-center text-sm text-muted-foreground">
        <MessagesSquare className="size-6" />
        <p>Choose a conversation to read it.</p>
      </div>
    </InboxShell>
  );
}
