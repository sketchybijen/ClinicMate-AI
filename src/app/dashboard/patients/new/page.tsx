import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { NewPatientForm } from "@/components/patients/new-patient-form";

export const metadata = { title: "Add patient" };
export const dynamic = "force-dynamic";

export default async function NewPatientPage() {
  try { await requirePracticeContext({ permission: "patients.edit" }); } catch { redirect("/dashboard/patients"); }
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Add patient</h1>
        <p className="text-sm text-muted-foreground">We check for existing records first so the same person is not added twice.</p>
      </div>
      <NewPatientForm />
    </div>
  );
}
