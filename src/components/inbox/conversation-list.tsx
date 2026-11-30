import Link from "next/link";
import { Bot, HandHelping, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ConversationListItem } from "@/lib/inbox/dto";
import { cn } from "@/lib/utils";
import { ChannelIcon, handoffText, relativeTime } from "./shared";

export function ConversationList({ items, selectedId, filtered, query }: { items: ConversationListItem[]; selectedId?: string; filtered: boolean; query: string }) {
  if (items.length === 0) {
    return (
      <p className="px-4 py-12 text-center text-sm text-muted-foreground">
        {filtered ? "No conversations match these filters." : "No conversations yet. Messages from patients will appear here."}
      </p>
    );
  }
  return (
    <ul className="divide-y" aria-label="Conversations">
      {items.map((c) => (
        <li key={c.id}>
          <Link
            href={`/dashboard/inbox/${c.id}${query}`}
            aria-current={c.id === selectedId ? "page" : undefined}
            className={cn("block space-y-1 px-4 py-3 hover:bg-muted/60", c.id === selectedId && "bg-muted")}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <ChannelIcon channel={c.channel} className="size-3.5 shrink-0 text-muted-foreground" />
                <span className={cn("truncate text-sm", c.unreadCount > 0 ? "font-semibold" : "font-medium")}>{c.patientName}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                {relativeTime(c.lastMessageAt)}
                {c.unreadCount > 0 && <Badge aria-label={`${c.unreadCount} unread`}>{c.unreadCount}</Badge>}
              </span>
            </div>
            <p className="truncate text-sm text-muted-foreground">{c.channel === "email" && c.subject ? c.subject : c.lastMessagePreview ?? "No messages yet"}</p>
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {c.hasOpenHandoff && <Badge className="bg-warning text-warning-foreground hover:bg-warning"><HandHelping className="size-3" /> Handover: {handoffText(c.handoffReason)}</Badge>}
              {c.aiPaused && <Badge variant="secondary"><Bot className="size-3" /> AI paused</Badge>}
              {c.hasPendingSuggestion && <Badge variant="outline"><Sparkles className="size-3" /> Suggested reply</Badge>}
              <span className="text-muted-foreground">{c.assignedToName ?? "Unassigned"}</span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
