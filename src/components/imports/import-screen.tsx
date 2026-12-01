"use client";

import { useState } from "react";
import { ImportWizard, RecentImports } from "./import-wizard";

export function ImportScreen() {
  const [key, setKey] = useState(0);
  return (
    <div className="space-y-5">
      <ImportWizard onFinished={() => setKey((k) => k + 1)} />
      <RecentImports refreshKey={key} />
    </div>
  );
}
