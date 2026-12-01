"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DocumentList } from "./document-list";

export function PatientDocumentsCard({ patientId, canUpload, canClinical }: { patientId: string; canUpload: boolean; canClinical: boolean }) {
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Documents</CardTitle></CardHeader>
      <CardContent><DocumentList patientId={patientId} canUpload={canUpload} canClinical={canClinical} compact /></CardContent>
    </Card>
  );
}
