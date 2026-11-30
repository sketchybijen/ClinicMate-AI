import Link from "next/link";
import { redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { listReviews } from "@/lib/database/patients";
import { ReviewList } from "@/components/patients/review-list";

export const metadata = { title: "Matches to review" };
export const dynamic = "force-dynamic";

export default async function ReviewsPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "patients.view" }); } catch { redirect("/dashboard"); }
  const reviews = await listReviews(ctx.supabase, ctx.practiceId);
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <Link href="/dashboard/patients" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ChevronLeft className="size-4" /> All patients</Link>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Matches to review</h1>
        <p className="text-sm text-muted-foreground">Nothing is added or changed until you decide, so the same person is never added twice by mistake.</p>
      </div>
      <ReviewList reviews={reviews} canEdit={can(ctx, "patients.edit")} />
    </div>
  );
}
