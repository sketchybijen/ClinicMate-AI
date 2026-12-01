"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/patients/api";

const STATUSES = [["all", "All patients"], ["active", "Active"], ["enquiry", "Enquiries"], ["inactive", "Inactive"], ["archived", "Archived"]] as const;

export function ExportPatients() {
  const [status, setStatus] = useState<string>("all");
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <label htmlFor="export-status" className="block text-xs font-medium">Export status</label>
        <select id="export-status" className={inputClass + " w-40"} value={status} onChange={(e) => setStatus(e.target.value)}>
          {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>
      <Button variant="outline" nativeButton={false} render={<a href={`/api/patients/export?status=${status}`} download />}>Export patients (CSV)</Button>
      <p className="basis-full text-xs text-muted-foreground">Exports are recorded in the audit log.</p>
    </div>
  );
}
