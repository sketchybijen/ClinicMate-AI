import Link from "next/link";
import type { AuthContext } from "@/lib/api/auth";
import { listConversations } from "@/lib/database/inbox";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { ConversationList } from "./conversation-list";

export type InboxParams = Record<string, string | undefined>;

/** Two-pane layout shared by /dashboard/inbox and /dashboard/inbox/[id]. On mobile only one pane shows. */
export async function InboxShell({ ctx, params, selectedId, children }: { ctx: AuthContext; params: InboxParams; selectedId?: string; children: React.ReactNode }) {
  const channel = params.channel === "whatsapp" || params.channel === "email" ? params.channel : "";
  const status = params.status === "closed" ? "closed" : "open";
  const assigned = params.assigned === "me" || params.assigned === "unassigned" ? params.assigned : "";
  const attention = params.needsAttention === "true";

  const items = await listConversations(ctx.supabase, ctx.practiceId, ctx.user.id, {
    channel: channel || undefined, status, assigned: assigned || undefined, needsAttention: attention ? "true" : undefined, limit: 100, offset: 0,
  });

  const build = (over: Partial<Record<string, string>>) => {
    const cur: Record<string, string> = { channel, status: status === "closed" ? "closed" : "", assigned, needsAttention: attention ? "true" : "" };
    const merged = { ...cur, ...over };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : "";
  };
  const base = selectedId ? `/dashboard/inbox/${selectedId}` : "/dashboard/inbox";
  const pill = (active: boolean) => cn("rounded-lg px-2.5 py-1 text-sm font-medium text-muted-foreground hover:bg-muted", active && "bg-muted text-foreground");
  const query = build({});
  const filtered = Boolean(channel || assigned || attention || status === "closed");

  const group = (label: string, opts: [string, string, boolean][]) => (
    <nav aria-label={label} className="flex flex-wrap gap-1">
      {opts.map(([text, q, active]) => <Link key={text} href={`${base}${q}`} className={pill(active)} aria-current={active ? "page" : undefined}>{text}</Link>)}
    </nav>
  );

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
          <p className="text-sm text-muted-foreground">WhatsApp and email conversations with patients, in one place.</p>
        </div>
        <Link href="/dashboard/inbox/templates" className="text-sm underline-offset-4 hover:underline">Message templates</Link>
      </div>
      <div className="grid gap-4 md:grid-cols-[22rem_1fr]">
        <Card className={cn("gap-0 overflow-hidden py-0", selectedId && "hidden md:block")}>
          <div className="space-y-2 border-b p-3">
            {group("Channel", [["All", build({ channel: "" }), !channel], ["WhatsApp", build({ channel: "whatsapp" }), channel === "whatsapp"], ["Email", build({ channel: "email" }), channel === "email"]])}
            {group("Status", [["Open", build({ status: "" }), status === "open"], ["Closed", build({ status: "closed" }), status === "closed"]])}
            {group("Assigned and attention", [
              ["Anyone", build({ assigned: "" }), !assigned], ["Mine", build({ assigned: "me" }), assigned === "me"], ["Unassigned", build({ assigned: "unassigned" }), assigned === "unassigned"],
              ["Needs attention", build({ needsAttention: attention ? "" : "true" }), attention],
            ])}
          </div>
          <div className="max-h-[70vh] overflow-y-auto"><ConversationList items={items} selectedId={selectedId} filtered={filtered} query={query} /></div>
        </Card>
        <div className={cn("min-w-0", !selectedId && "hidden md:block")}>{children}</div>
      </div>
    </div>
  );
}
