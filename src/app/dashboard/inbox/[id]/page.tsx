import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { getConversationDetail, listTemplates } from "@/lib/database/inbox";
import { listTeam } from "@/lib/database/patients";
import { InboxShell } from "@/components/inbox/inbox-shell";
import { ConversationThread } from "@/components/inbox/conversation-thread";

export const metadata = { title: "Inbox" };
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "conversations.view" }); } catch { redirect("/dashboard"); }
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const query = await searchParams;
  const conversation = await getConversationDetail(ctx.supabase, ctx.practiceId, id);
  if (!conversation) notFound();
  const canReply = can(ctx, "conversations.reply");
  const canManage = can(ctx, "conversations.manage");
  const [team, templates] = await Promise.all([
    canManage ? listTeam(ctx.supabase, ctx.practiceId, ctx.organisationId) : Promise.resolve([]),
    canReply ? listTemplates(ctx.supabase, ctx.practiceId, { channel: conversation.channel, activeOnly: true }) : Promise.resolve([]),
  ]);
  const practiceName = ctx.practices.find((p) => p.id === ctx.practiceId)?.name ?? "";

  return (
    <InboxShell ctx={ctx} params={query} selectedId={id}>
      <Link href="/dashboard/inbox" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground md:hidden"><ArrowLeft className="size-4" /> All conversations</Link>
      <ConversationThread
        key={id}
        conversation={conversation}
        team={team}
        templates={templates.filter((t) => t.category !== "marketing")}
        practiceName={practiceName}
        canReply={canReply}
        canManage={canManage}
      />
    </InboxShell>
  );
}
