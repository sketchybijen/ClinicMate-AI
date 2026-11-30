import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, CalendarClock, Inbox, MessageSquarePlus, Bot, PhoneCall } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { getDashboardSummary } from "@/lib/database/dashboard";
import { Badge } from "@/components/ui/badge";
import { ConnectionBadge } from "@/components/settings/connection-badge";
import { whatsappMode } from "@/lib/whatsapp/client";
import { describeConnection } from "@/lib/whatsapp/status";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

function StatCard({ label, value, icon: Icon, tone }: {
  label: string; value: number; icon: typeof Inbox; tone?: "warning" | "success";
}) {
  return (
    <Card>
      <CardContent className="flex items-center gap-4 pt-4">
        <span className={`flex size-10 items-center justify-center rounded-xl ${
          tone === "warning" ? "bg-warning text-warning-foreground" : tone === "success" ? "bg-success text-success-foreground" : "bg-muted text-muted-foreground"}`}>
          <Icon className="size-5" />
        </span>
        <div>
          <p className="text-2xl font-semibold leading-none">{value}</p>
          <p className="mt-1 text-sm text-muted-foreground">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

export default async function OverviewPage() {
  let ctx;
  try { ctx = await requirePracticeContext(); } catch { redirect("/login"); }
  const { counts, aiEnabled, whatsapp, recentConversations } = await getDashboardSummary(ctx.supabase, ctx.practiceId);

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
        <p className="text-sm text-muted-foreground">What&apos;s happening on your WhatsApp.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total enquiries" value={counts.total_enquiries} icon={Inbox} />
        <StatCard label="New this week" value={counts.new_enquiries} icon={MessageSquarePlus} />
        <StatCard label="Pending requests" value={counts.pending_requests} icon={CalendarClock} tone={counts.pending_requests > 0 ? "warning" : undefined} />
        <StatCard label="Open handovers" value={counts.open_handoffs} icon={AlertTriangle} tone={counts.open_handoffs > 0 ? "warning" : undefined} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><Bot className="size-4" /> AI receptionist</CardTitle></CardHeader>
          <CardContent>
            {aiEnabled
              ? <Badge className="bg-success text-success-foreground hover:bg-success">Active</Badge>
              : <Badge className="bg-warning text-warning-foreground hover:bg-warning">Switched off</Badge>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2 text-base"><PhoneCall className="size-4" /> WhatsApp</CardTitle></CardHeader>
          <CardContent>
            <div className="flex items-center gap-3">
              <ConnectionBadge {...describeConnection(whatsapp ? { status: whatsapp.status, last_error: null } : null, whatsappMode())} />
              {whatsapp?.status !== "connected" && (
                <Link href="/dashboard/settings" className="text-sm font-medium underline-offset-4 hover:underline">
                  {whatsapp ? "Review connection" : "Connect WhatsApp"}
                </Link>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Recent conversations</CardTitle></CardHeader>
        <CardContent>
          {recentConversations.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No conversations yet. They&apos;ll appear here as patients message your WhatsApp number.
            </p>
          ) : (
            <ul className="divide-y">
              {recentConversations.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="min-w-0">
                    {/* The overview query does not carry the patient id, so link through patient search on their WhatsApp number. */}
                    <Link href={`/dashboard/patients?q=${encodeURIComponent(c.patients?.wa_id ?? c.patients?.name ?? "")}`} className="block truncate text-sm font-medium underline-offset-4 hover:underline">
                      {c.patients?.name ?? `+${c.patients?.wa_id}`}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">{c.last_message_preview}</p>
                  </div>
                  {c.unread_count > 0 && <Badge className="bg-warning text-warning-foreground hover:bg-warning">{c.unread_count} new</Badge>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
