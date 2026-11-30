"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { api, errorText, type KnowledgeData } from "./api";
import { BusinessSection } from "./business-section";
import { EntriesSection } from "./entries-section";
import { FaqsSection } from "./faqs-section";
import { PoliciesSection } from "./policies-section";
import { PublishBar } from "./publish-bar";
import { ServicesSection } from "./services-section";

const LINKS = [["business", "Business"], ["services", "Services"], ["faqs", "FAQs"], ["policies", "Policies"], ["custom", "Custom information"]] as const;

/** The Knowledge Centre: everything your AI receptionist knows, with a draft and publish step. */
export function KnowledgeCentre() {
  const [data, setData] = useState<KnowledgeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const refresh = () => setReloads((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const r = await api<KnowledgeData>("GET", "/api/knowledge");
      if (cancelled) return;
      if (r.ok) { setData(r.data); setError(null); } else setError(errorText(r));
    })();
    return () => { cancelled = true; };
  }, [reloads]);

  if (error && !data) {
    return (
      <div role="alert" className="rounded-xl border border-destructive/30 bg-card p-4 text-sm">
        <p className="font-medium text-destructive">Couldn&apos;t load your Knowledge Centre</p>
        <p className="mt-1 text-muted-foreground">{error}</p>
        <p className="mt-2 text-muted-foreground">If this is a new setup, make sure the latest database migration (Knowledge Centre) has been applied.</p>
      </div>
    );
  }
  if (!data) return <div className="space-y-4"><Skeleton className="h-24 w-full rounded-2xl" /><Skeleton className="h-64 w-full rounded-2xl" /><Skeleton className="h-64 w-full rounded-2xl" /></div>;

  // Forms remount only when THEIR data changes, so typing in one section is never wiped by saving another.
  const k = (v: unknown) => JSON.stringify(v);
  return (
    <div className="space-y-6">
      <PublishBar data={data} refresh={refresh} />
      <nav aria-label="Sections" className="flex flex-wrap gap-2 text-sm">
        {LINKS.map(([id, label]) => <a key={id} href={`#${id}`} className="rounded-full border bg-card px-3 py-1 hover:bg-muted">{label}</a>)}
      </nav>
      {!data.canEdit && <p className="rounded-lg border bg-card p-3 text-sm text-muted-foreground">You can view this information. Only the practice owner or an admin can change it.</p>}
      <BusinessSection key={k(data.business)} business={data.business} canEdit={data.canEdit} refresh={refresh} />
      <ServicesSection services={data.services} canEdit={data.canEdit} refresh={refresh} />
      <FaqsSection faqs={data.faqs} canEdit={data.canEdit} refresh={refresh} />
      <PoliciesSection key={k(data.policies)} policies={data.policies} canEdit={data.canEdit} refresh={refresh} />
      <EntriesSection entries={data.entries} canEdit={data.canEdit} refresh={refresh} />
    </div>
  );
}
