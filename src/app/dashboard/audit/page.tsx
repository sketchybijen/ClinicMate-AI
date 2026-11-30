import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { listAudit } from "@/lib/database/patients";
import { auditQuery } from "@/lib/validation/patients";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const metadata = { title: "Audit log" };
export const dynamic = "force-dynamic";

const PAGE = 50;
const ENTITIES = [
  ["", "Everything"], ["patient", "Patients"], ["patient_contact", "Contact details"], ["consent", "Consent"],
  ["patient_external_id", "Practice system links"], ["patient_match_review", "Match reviews"], ["member", "Team"],
] as const;

const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(iso));
const humanise = (v: string) => v.replace(/_/g, " ").replace(/\./g, " · ");

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "audit.view" }); } catch { redirect("/dashboard"); }
  const raw = await searchParams;
  const parsed = auditQuery.safeParse({ entityType: raw.entity || undefined, limit: PAGE, offset: raw.offset ?? 0 });
  const q = parsed.success ? parsed.data : { entityType: undefined, entityId: undefined, action: undefined, limit: PAGE, offset: 0 };

  const rows = await listAudit(ctx.supabase, ctx.practiceId, { entityType: q.entityType, limit: PAGE + 1, offset: q.offset });
  const hasMore = rows.length > PAGE;
  const events = rows.slice(0, PAGE);

  const href = (entity: string | undefined, offset: number) => {
    const p = new URLSearchParams();
    if (entity) p.set("entity", entity);
    if (offset > 0) p.set("offset", String(offset));
    const s = p.toString();
    return `/dashboard/audit${s ? `?${s}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit log</h1>
        <p className="text-sm text-muted-foreground">The audit log records what changed and who changed it, never the values. It cannot be edited or deleted.</p>
      </div>

      <nav aria-label="Filter by record type" className="flex flex-wrap gap-1">
        {ENTITIES.map(([k, l]) => (
          <Link key={k} href={href(k || undefined, 0)} aria-current={(q.entityType ?? "") === k ? "page" : undefined}
            className={cn("rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted", (q.entityType ?? "") === k && "bg-muted text-foreground")}>{l}</Link>
        ))}
      </nav>

      <Card>
        <CardContent className="p-0">
          {events.length === 0 ? <p className="px-4 py-12 text-center text-sm text-muted-foreground">No events recorded yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr><th scope="col" className="px-4 py-2 font-medium">When</th><th scope="col" className="px-4 py-2 font-medium">Who</th><th scope="col" className="px-4 py-2 font-medium">What</th><th scope="col" className="hidden px-4 py-2 font-medium md:table-cell">Details</th></tr>
                </thead>
                <tbody className="divide-y">
                  {events.map((e) => {
                    const fields = (e.metadata.changed_fields ?? e.metadata.changedFields) as string[] | undefined;
                    return (
                      <tr key={e.id} className="align-top">
                        <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">{when(e.createdAt)}</td>
                        <td className="px-4 py-2.5">{e.actorType === "user" ? (e.actorName ?? "A team member") : <Badge variant="secondary">{e.actorType === "ai" ? "AI assistant" : "System"}</Badge>}</td>
                        <td className="px-4 py-2.5">
                          <span className="font-medium">{humanise(e.action)}</span>
                          {e.entityType === "patient" && e.entityId && e.action !== "patient.erase" && e.action !== "patient.delete" && (
                            <> · <Link href={`/dashboard/patients/${e.entityId}`} className="text-muted-foreground underline-offset-4 hover:underline">open patient</Link></>
                          )}
                        </td>
                        <td className="hidden px-4 py-2.5 text-muted-foreground md:table-cell">
                          {fields?.length ? `Changed: ${fields.map(humanise).join(", ")}` : [e.metadata.kind, e.metadata.purpose, e.metadata.channel, e.metadata.status, e.metadata.role, e.metadata.reason].filter(Boolean).map(String).map(humanise).join(" · ")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {(q.offset > 0 || hasMore) && (
        <nav aria-label="Pagination" className="flex justify-between text-sm">
          {q.offset > 0 ? <Link href={href(q.entityType, Math.max(0, q.offset - PAGE))} className="font-medium underline-offset-4 hover:underline">← Newer</Link> : <span />}
          {hasMore && <Link href={href(q.entityType, q.offset + PAGE)} className="font-medium underline-offset-4 hover:underline">Older →</Link>}
        </nav>
      )}
    </div>
  );
}
