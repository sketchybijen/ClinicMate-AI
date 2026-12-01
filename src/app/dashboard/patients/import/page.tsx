import Link from "next/link";
import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { ImportScreen } from "@/components/imports/import-screen";

export const metadata = { title: "Import patients" };
export const dynamic = "force-dynamic";

export default async function ImportPage() {
  try { await requirePracticeContext({ permission: "patients.import" }); } catch { redirect("/dashboard/patients"); }
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <Link href="/dashboard/patients" className="text-sm text-muted-foreground underline-offset-4 hover:underline">← Patients</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Import patients</h1>
        <p className="text-sm text-muted-foreground">Bring patients over from another system using a CSV file.</p>
      </div>
      <ImportScreen />
    </div>
  );
}
