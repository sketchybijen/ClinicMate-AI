"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import type { KnowledgeOverviewDto } from "@/lib/knowledge/dto";
import { ItemsSection } from "./items-section";
import { PracticeSection } from "./practice-section";
import { PublishBar } from "./publish-bar";
import { ServicesSection } from "./services-section";

/** Tab names. The database labels are long; these read better in a row of tabs. */
const TAB_LABELS: Record<string, string> = {
  services: "Service notes", pricing: "Pricing notes", opening_hours_locations: "Hours and access notes",
  payment_options: "Payment options", practice_information: "Practice information", preparation: "Preparation",
};

/**
 * The Knowledge Centre: everything your assistant knows, with a draft and publish step.
 * Tabs: practice and locations, services and prices, then one tab per category of written knowledge.
 */
export function KnowledgeCentre({ overview }: { overview: KnowledgeOverviewDto }) {
  const { categories, items, services, locations, practice, can } = overview;
  const [tab, setTab] = useState("_practice");

  const locationOptions = useMemo(() => locations.filter((l) => l.isActive).map((l) => ({ id: l.id, name: l.name })), [locations]);
  const sorted = useMemo(() => [...categories].sort((a, b) => a.sortOrder - b.sortOrder), [categories]);

  const pendingIn = (category: string) => items.filter((i) => i.category === category && (i.hasPendingChanges || i.status === "draft") && i.status !== "archived").length;
  const reviewIn = (category: string) => items.filter((i) => i.category === category && i.needsClinicalReview).length;
  const tabs = [
    { id: "_practice", label: "Practice and locations", count: (practice.pendingName ? 1 : 0) + locations.filter((l) => l.hasPendingChanges || l.publishedAt === null).length, review: 0 },
    { id: "_services", label: "Services and prices", count: services.filter((s) => (s.hasPendingChanges || s.status === "draft") && s.status !== "archived").length, review: 0 },
    ...sorted.map((c) => ({ id: c.key, label: TAB_LABELS[c.key] ?? c.label, count: pendingIn(c.key), review: reviewIn(c.key) })),
  ];
  const category = sorted.find((c) => c.key === tab);

  return (
    <div className="space-y-6">
      <PublishBar overview={overview} />
      {!can.edit && <p className="rounded-lg border bg-card p-3 text-sm text-muted-foreground">You can view this information. Only a practice manager or owner can change it.</p>}

      <div role="tablist" aria-label="Knowledge categories" className="flex flex-wrap gap-1.5">
        {tabs.map((t) => (
          <button
            key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors ${tab === t.id ? "bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`}
          >
            {t.label}
            {t.count > 0 && <span className="rounded-full bg-warning px-1.5 text-xs text-warning-foreground" aria-label={`${t.count} unpublished`}>{t.count}</span>}
            {t.review > 0 && <Badge variant="secondary" className="px-1.5 text-xs" aria-label={`${t.review} waiting for clinical review`}>review</Badge>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "_practice" && <PracticeSection practice={practice} locations={locations} can={can} />}
        {tab === "_services" && <ServicesSection services={services} locations={locationOptions} can={can} />}
        {category && <ItemsSection key={category.key} category={category} items={items} locations={locationOptions} can={can} />}
      </div>
    </div>
  );
}
