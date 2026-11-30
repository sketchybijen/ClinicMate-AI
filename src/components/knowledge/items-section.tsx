"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, ArchiveRestore, BadgeCheck, History, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import type { CategoryDto, KnowledgeItemDto, KnowledgeOverviewDto } from "@/lib/knowledge/dto";
import { api, errorText, formatDate, formatWhen } from "./api";
import { HistoryDialog } from "./history-dialog";
import { ItemEditor } from "./item-editor";
import { AssistantLine, ClinicalBadge, QUOTE_ONLY_NOTE, ScopeBadge, SectionNote, StatusBadge } from "./ui";

type Can = KnowledgeOverviewDto["can"];
type Location = { id: string; name: string };

/** One piece of knowledge: what it says, who it applies to, whether the assistant uses it, and what you can do with it. */
function ItemRow({ item, items, locations, category, can }: { item: KnowledgeItemDto; items: KnowledgeItemDto[]; locations: Location[]; category: CategoryDto; can: Can }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);

  const editable = item.inherited ? can.editShared : can.edit;
  const shown = item.pending ?? item;
  const neverPublished = item.status === "draft" && !item.publishedAt;

  async function act(label: string, method: string, url: string, body?: unknown, confirm?: string) {
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true);
    const r = await api(method, url, body);
    setBusy(false);
    if (!r.ok) { toast.error(errorText(r)); return; }
    toast.success(label);
    router.refresh();
  }

  return (
    <div className={`space-y-2 rounded-xl border p-3 ${item.status === "archived" ? "bg-muted/30" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{shown.title}</p>
            <ScopeBadge scope={item.scope} locationName={item.locationName} />
            <StatusBadge status={item.status} versionNo={item.versionNo} hasPending={item.hasPendingChanges} />
          </div>
          <p className="whitespace-pre-wrap text-sm text-muted-foreground">{shown.body.length > 400 ? `${shown.body.slice(0, 400)}…` : shown.body}</p>
          {item.hasPendingChanges && item.status === "published" && <p className="text-xs text-warning-foreground">Showing your unpublished edit. Patients still get the published version until you publish.</p>}
          {shown.keywords && <p className="text-xs text-muted-foreground">Also known as: {shown.keywords}</p>}
          {(shown.effectiveFrom || shown.expiresOn) && (
            <p className="text-xs text-muted-foreground">
              {shown.effectiveFrom ? `From ${formatDate(shown.effectiveFrom)}` : ""}{shown.effectiveFrom && shown.expiresOn ? " · " : ""}{shown.expiresOn ? `Until ${formatDate(shown.expiresOn)}` : ""}
            </p>
          )}
          {item.overridesTitle && <p className="text-xs text-muted-foreground">Overrides: {item.overridesTitle}</p>}
          {item.slot && <p className="text-xs text-muted-foreground">Standard item: {item.slot.replace(/_/g, " ")}</p>}
          {category.aiHandling === "quote_only" && (
            <ClinicalBadge needsReview={item.needsClinicalReview} reviewedOn={item.clinicallyReviewedOn} reviewedBy={item.clinicallyReviewedByName} />
          )}
          <AssistantLine use={item.assistant} />
          <p className="text-xs text-muted-foreground">
            {item.createdByName ? `Created by ${item.createdByName}. ` : ""}Updated {formatWhen(item.updatedAt)}{item.updatedByName ? ` by ${item.updatedByName}` : ""}.
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          {editable && item.status !== "archived" && (
            <label className="flex items-center gap-2 text-xs">
              <Switch size="sm" checked={item.aiVisible} disabled={busy} aria-label={`Assistant can use ${shown.title}`}
                onCheckedChange={(v) => act(v ? "The assistant can use this" : "Hidden from the assistant", "PATCH", `/api/knowledge/items/${item.id}`, { aiVisible: v })} />
              Assistant can use this
            </label>
          )}
          <div className="flex flex-wrap justify-end gap-1">
            {can.clinicalReview && item.needsClinicalReview && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act("Marked as clinically reviewed. The assistant can now use it.", "POST", `/api/knowledge/items/${item.id}/review`, undefined,
                "Confirm that you have read this wording and it is accurate for your practice? The assistant will then quote it exactly.")}>
                <BadgeCheck className="size-4" /> Mark as clinically reviewed
              </Button>
            )}
            <Button size="icon-sm" variant="ghost" aria-label={`History of ${shown.title}`} onClick={() => setHistory(true)}><History className="size-4" /></Button>
            {editable && item.status !== "archived" && <Button size="icon-sm" variant="ghost" aria-label={`Edit ${shown.title}`} onClick={() => setEditing(true)}><Pencil className="size-4" /></Button>}
            {editable && item.status !== "archived" && (
              <Button size="icon-sm" variant="ghost" aria-label={`Archive ${shown.title}`} disabled={busy}
                onClick={() => act("Archived. The assistant has stopped using it.", "POST", `/api/knowledge/items/${item.id}/archive`, undefined, `Archive "${shown.title}"? The assistant stops using it straight away. You can restore it later.`)}>
                <Archive className="size-4" />
              </Button>
            )}
            {editable && item.status === "archived" && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => act("Restored as a draft. Publish to make it live.", "POST", `/api/knowledge/items/${item.id}/unarchive`)}>
                <ArchiveRestore className="size-4" /> Restore as draft
              </Button>
            )}
            {editable && neverPublished && (
              <Button size="icon-sm" variant="ghost" aria-label={`Delete ${shown.title}`} disabled={busy}
                onClick={() => act("Deleted", "DELETE", `/api/knowledge/items/${item.id}`, undefined, `Delete the draft "${shown.title}"? It has never been published.`)}>
                <Trash2 className="size-4" />
              </Button>
            )}
          </div>
        </div>
      </div>
      {editing && <ItemEditor open onOpenChange={setEditing} category={category} item={item} items={items} locations={locations} can={can} />}
      {history && <HistoryDialog open onOpenChange={setHistory} title={shown.title} baseUrl={`/api/knowledge/items/${item.id}`} canRestore={editable} />}
    </div>
  );
}

/** All knowledge of one category: shared with the group, this practice's, and per-location items. */
export function ItemsSection({ category, items, locations, can }: { category: CategoryDto; items: KnowledgeItemDto[]; locations: Location[]; can: Can }) {
  const [adding, setAdding] = useState(false);
  const mine = items.filter((i) => i.category === category.key);
  const rank = { organisation: 0, practice: 1, location: 2 } as const;
  const sorted = [...mine].sort((a, b) => rank[a.scope] - rank[b.scope] || a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
  const live = sorted.filter((i) => i.status !== "archived");
  const archived = sorted.filter((i) => i.status === "archived");

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><CardTitle>{category.label}</CardTitle><CardDescription>{category.description}</CardDescription></div>
          {can.edit && <Button size="sm" onClick={() => setAdding(true)}><Plus className="size-4" /> Add</Button>}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {category.aiHandling === "quote_only" && <p role="note" className="rounded-lg bg-muted/60 p-3 text-sm">{QUOTE_ONLY_NOTE}</p>}
        {live.length === 0 && <SectionNote>Nothing here yet.{can.edit ? " Use Add to create the first one." : ""}</SectionNote>}
        {live.map((i) => <ItemRow key={i.id} item={i} items={items} locations={locations} category={category} can={can} />)}
        {archived.length > 0 && (
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-medium">Archived ({archived.length})</summary>
            <div className="mt-3 space-y-3">{archived.map((i) => <ItemRow key={i.id} item={i} items={items} locations={locations} category={category} can={can} />)}</div>
          </details>
        )}
      </CardContent>
      {adding && <ItemEditor open onOpenChange={setAdding} category={category} items={items} locations={locations} can={can} />}
    </Card>
  );
}
