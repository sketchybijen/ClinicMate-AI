import Link from "next/link";
import { redirect } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { listPatients, listReviews } from "@/lib/database/patients";
import { patientListQuery } from "@/lib/validation/patients";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { OptedOutBadge, StatusBadge } from "@/components/patients/shared";
import { ExportPatients } from "@/components/imports/export-button";
import { cn } from "@/lib/utils";

export const metadata = { title: "Patients" };
export const dynamic = "force-dynamic";

const PAGE = 25;
const TABS = [
  { key: "", label: "All" }, { key: "enquiry", label: "Enquiries" }, { key: "active", label: "Active" },
  { key: "inactive", label: "Inactive" }, { key: "archived", label: "Archived" },
];

const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "");
const dob = (iso: string | null) => (iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${iso}T00:00:00`)) : "");

export default async function PatientsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "patients.view" }); } catch { redirect("/dashboard"); }
  const raw = await searchParams;
  const parsed = patientListQuery.safeParse({ q: raw.q, status: raw.status || undefined, limit: PAGE, offset: raw.offset ?? 0 });
  const query = parsed.success ? parsed.data : { q: undefined, status: undefined, limit: PAGE, offset: 0 };
  const canEdit = can(ctx, "patients.edit");

  const [patients, reviews] = await Promise.all([
    listPatients(ctx.supabase, ctx.practiceId, { q: query.q || undefined, status: query.status, limit: PAGE + 1, offset: query.offset }),
    canEdit ? listReviews(ctx.supabase, ctx.practiceId) : Promise.resolve([]),
  ]);
  const hasMore = patients.length > PAGE;
  const rows = patients.slice(0, PAGE);

  const href = (over: Record<string, string | number | undefined>) => {
    const p = new URLSearchParams();
    const merged = { q: query.q, status: query.status, offset: query.offset, ...over };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && !(k === "offset" && Number(v) === 0)) p.set(k, String(v));
    const s = p.toString();
    return `/dashboard/patients${s ? `?${s}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Patients</h1>
          <p className="text-sm text-muted-foreground">Everyone who has contacted the practice or been added by staff.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(ctx, "patients.import") && <Button variant="outline" nativeButton={false} render={<Link href="/dashboard/patients/import" />}>Import patients</Button>}
          {canEdit && (
            <Button nativeButton={false} render={<Link href="/dashboard/patients/new" />}><Plus className="size-4" /> Add patient</Button>
          )}
        </div>
      </div>

      {can(ctx, "patients.export") && <ExportPatients />}

      {reviews.length > 0 && (
        <Link href="/dashboard/patients/reviews" className="block rounded-xl border border-warning bg-warning/20 px-4 py-3 text-sm font-medium hover:bg-warning/30">
          {reviews.length} possible duplicate {reviews.length === 1 ? "match needs" : "matches need"} your review →
        </Link>
      )}

      <form method="get" action="/dashboard/patients" role="search" className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
          <Input name="q" defaultValue={query.q ?? ""} aria-label="Search patients" placeholder="Search by name, phone, email, date of birth or record number" className="pl-8" />
        </div>
        {query.status && <input type="hidden" name="status" value={query.status} />}
        <Button type="submit" variant="outline">Search</Button>
      </form>

      <nav aria-label="Filter by status" className="flex flex-wrap gap-1">
        {TABS.map((t) => (
          <Link key={t.key} href={href({ status: t.key || undefined, offset: 0 })}
            className={cn("rounded-lg px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted", (query.status ?? "") === t.key && "bg-muted text-foreground")}
            aria-current={(query.status ?? "") === t.key ? "page" : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>

      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="px-4 py-12 text-center text-sm text-muted-foreground">
              {query.q ? "No patients match that search." : "No patients here yet. They appear when someone messages your WhatsApp number or when you add them."}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Name</th>
                    <th scope="col" className="px-4 py-2 font-medium">Date of birth</th>
                    <th scope="col" className="px-4 py-2 font-medium">Phone</th>
                    <th scope="col" className="hidden px-4 py-2 font-medium md:table-cell">Email</th>
                    <th scope="col" className="px-4 py-2 font-medium">Status</th>
                    <th scope="col" className="hidden px-4 py-2 font-medium lg:table-cell">Last message</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {rows.map((p) => (
                    <tr key={p.id} className="hover:bg-muted/40">
                      <td className="px-4 py-2.5"><Link href={`/dashboard/patients/${p.id}`} className="font-medium underline-offset-4 hover:underline">{p.displayName}</Link></td>
                      <td className="px-4 py-2.5 text-muted-foreground">{dob(p.dateOfBirth)}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">{p.primaryPhone}</td>
                      <td className="hidden max-w-56 truncate px-4 py-2.5 text-muted-foreground md:table-cell">{p.primaryEmail}</td>
                      <td className="px-4 py-2.5"><div className="flex flex-wrap gap-1"><StatusBadge status={p.status} />{p.optedOut && <OptedOutBadge />}</div></td>
                      <td className="hidden px-4 py-2.5 text-muted-foreground lg:table-cell">{when(p.lastMessageAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {(query.offset > 0 || hasMore) && (
        <nav aria-label="Pagination" className="flex justify-between text-sm">
          {query.offset > 0 ? <Link href={href({ offset: Math.max(0, query.offset - PAGE) })} className="font-medium underline-offset-4 hover:underline">← Previous</Link> : <span />}
          {hasMore && <Link href={href({ offset: query.offset + PAGE })} className="font-medium underline-offset-4 hover:underline">Next →</Link>}
        </nav>
      )}
    </div>
  );
}
