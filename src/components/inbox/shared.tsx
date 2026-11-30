import { Mail, MessageCircle } from "lucide-react";
import type { Channel } from "@/lib/inbox/dto";

export function ChannelIcon({ channel, className }: { channel: Channel; className?: string }) {
  const Icon = channel === "email" ? Mail : MessageCircle;
  return <Icon className={className ?? "size-3.5"} aria-label={channel === "email" ? "Email" : "WhatsApp"} role="img" />;
}

export const channelLabel = (c: Channel) => (c === "email" ? "Email" : "WhatsApp");

/** "5 min ago", "Yesterday", "12 Mar". */
export function relativeTime(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  if (hrs < 48) return "Yesterday";
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(d);
}

export const handoffText = (reason: string | null) => (reason ? reason.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "Needs the practice team");
