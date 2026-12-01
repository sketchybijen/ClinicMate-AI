import { redirect } from "next/navigation";
import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { DocumentList } from "@/components/documents/document-list";

export const metadata = { title: "Documents" };
export const dynamic = "force-dynamic";

export default async function DocumentsPage() {
  let ctx;
  try { ctx = await requirePracticeContext({ permission: "documents.view" }); } catch { redirect("/dashboard"); }
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
        <p className="text-sm text-muted-foreground">Clinical documents are visible only to clinicians.</p>
        <p className="text-sm text-muted-foreground">Every time someone opens a file it is recorded in the audit log.</p>
      </div>
      <DocumentList canUpload={can(ctx, "documents.upload")} canClinical={can(ctx, "documents.clinical")} />
    </div>
  );
}
