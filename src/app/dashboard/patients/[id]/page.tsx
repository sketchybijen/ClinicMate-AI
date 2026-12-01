import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { getPatientDetail, getTimeline, listTeam, logPatientView } from "@/lib/database/patients";
import { uuidSchema } from "@/lib/validation/whatsapp";
import { OptedOutBadge, SOURCE_LABELS, StatusBadge } from "@/components/patients/shared";
import { ConsentCard, ContactsCard, DetailsCard, ExternalIdsCard, PreferencesCard } from "@/components/patients/profile-cards";
import { PatientAppointmentsCard } from "@/components/calendar/patient-appointments-card";
import { PatientDocumentsCard } from "@/components/documents/patient-documents-card";
import { DataRightsCard, EnquiriesCard, PatientTasksCard, Timeline } from "@/components/patients/profile-work";

export const metadata = { title: "Patient" };
export const dynamic = "force-dynamic";

export default async function PatientPage({ params }: { params: Promise<{ id: string }> }) {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "patients.view" }); } catch { redirect("/dashboard"); }
  const { id } = await params;
  if (!uuidSchema.safeParse(id).success) notFound();

  const patient = await getPatientDetail(ctx.supabase, ctx.practiceId, id);
  if (!patient) notFound();

  // Opening a record is itself audited.
  await logPatientView(ctx.supabase, ctx.practiceId, id);

  const [timeline, team] = await Promise.all([
    getTimeline(ctx.supabase, id, { limit: 30, offset: 0 }),
    listTeam(ctx.supabase, ctx.practiceId, ctx.organisationId),
  ]);
  const canEdit = can(ctx, "patients.edit");

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <Link href="/dashboard/patients" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ChevronLeft className="size-4" /> All patients</Link>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">{patient.displayName}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <StatusBadge status={patient.status} />
          {patient.optedOut && <OptedOutBadge />}
          <span>{SOURCE_LABELS[patient.source] ?? patient.source}</span>
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          <DetailsCard patient={patient} canEdit={canEdit} />
          <ContactsCard patient={patient} canEdit={canEdit} />
          <PreferencesCard patient={patient} canEdit={canEdit} />
          <ConsentCard patient={patient} canEdit={canEdit} />
          <ExternalIdsCard patient={patient} />
        </div>
        <div className="space-y-5">
          {can(ctx, "appointments.view") && <PatientAppointmentsCard patientId={patient.id} />}
          {can(ctx, "documents.view") && <PatientDocumentsCard patientId={patient.id} canUpload={can(ctx, "documents.upload")} canClinical={can(ctx, "documents.clinical")} />}
          <EnquiriesCard patient={patient} team={team} canEdit={canEdit} />
          <PatientTasksCard patient={patient} team={team} canEdit={canEdit} />
          <Timeline patientId={patient.id} initial={timeline} team={team} />
          <DataRightsCard patient={patient} canExport={can(ctx, "patients.export")} canErase={can(ctx, "patients.delete")} />
        </div>
      </div>
    </div>
  );
}
