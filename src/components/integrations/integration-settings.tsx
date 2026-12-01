"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, CircleSlash } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { INTEGRATION_PROVIDERS, PROVIDER_LABELS } from "@/lib/integrations/adapter";
import { api, errorText, formatDateTime } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";

interface Integration {
  id: string; provider: string; providerLabel: string; status: "disconnected" | "connected" | "error";
  settings: Record<string, unknown>; syncPatients: boolean; lastSyncAt: string | null; lastSyncRunId: string | null; lastError: string | null;
}
interface SyncResult { outcome: "started" | "nothing"; runId?: string; records?: number }

const STATUS = {
  connected: { text: "Connected", Icon: CheckCircle2 },
  disconnected: { text: "Not connected", Icon: CircleSlash },
  error: { text: "Connection problem", Icon: AlertTriangle },
} as const;

function ProviderCard({ provider, initial, canEdit }: { provider: string; initial: Integration | null; canEdit: boolean }) {
  const [integ, setInteg] = useState<Integration | null>(initial);
  const [syncPatients, setSyncPatients] = useState(initial?.syncPatients ?? false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const id = `int-${provider}`;
  const label = (PROVIDER_LABELS as Record<string, string>)[provider] ?? provider;
  const status = STATUS[integ?.status ?? "disconnected"];
  const connected = integ?.status === "connected";

  function apply(i: Integration) { setInteg(i); setSyncPatients(i.syncPatients); }
  async function refresh() {
    const res = await api<Integration[]>("GET", "/api/integrations");
    if (res.ok) { const m = res.data?.find((x) => x.provider === provider); if (m) apply(m); }
  }

  async function save() {
    setBusy("save"); setError(null); setResult(null); setRunId(null);
    const res = await api<Integration>("PUT", "/api/integrations", { provider, settings: integ?.settings ?? {}, syncPatients });
    setBusy(null);
    if (!res.ok) { setError(errorText(res)); return; }
    apply(res.data);
    setResult("Settings saved. The connection was switched off, so enter the API key again and press Connect.");
  }
  async function connect(e: React.FormEvent) {
    e.preventDefault();
    if (!apiKey.trim()) { setError("Enter the API key."); return; }
    setBusy("connect"); setError(null); setResult(null); setRunId(null);
    const res = await api<{ connected: boolean; message?: string }>("PUT", `/api/integrations/${provider}/credentials`, { credentials: { apiKey: apiKey.trim() } });
    setBusy(null);
    if (!res.ok) { setError(errorText(res)); return; }
    setApiKey("");
    setResult(res.data?.message ?? "Connected.");
    await refresh();
  }
  async function disconnect() {
    setBusy("disconnect"); setError(null); setResult(null); setRunId(null);
    const res = await api("DELETE", `/api/integrations/${provider}/credentials`);
    setBusy(null);
    if (!res.ok) { setError(errorText(res)); return; }
    setResult("Disconnected.");
    await refresh();
  }
  async function syncNow() {
    setBusy("sync"); setError(null); setResult(null); setRunId(null);
    const res = await api<SyncResult>("POST", `/api/integrations/${provider}/sync`);
    setBusy(null);
    if (!res.ok) { setError(errorText(res)); return; }
    if (res.data?.outcome === "started") { setRunId(res.data.runId ?? null); setResult("Sync started."); }
    else setResult("Nothing new to sync.");
    await refresh();
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-4">
          <CardTitle className="text-base">{label}</CardTitle>
          <span className="inline-flex items-center gap-1.5 text-sm font-medium"><status.Icon className="size-4" aria-hidden="true" /> {status.text}</span>
        </div>
        <CardDescription>Last sync: {formatDateTime(integ?.lastSyncAt)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {integ?.lastError && <p className="text-sm text-destructive">Last error: {integ.lastError}</p>}

        <div className="flex items-center justify-between gap-4">
          <label htmlFor={`${id}-sync`} className="text-sm font-medium">Sync patients</label>
          <Switch id={`${id}-sync`} checked={syncPatients} disabled={!canEdit} onCheckedChange={setSyncPatients} />
        </div>

        {canEdit ? (
          <>
            <div className="space-y-2">
              <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={save}>{busy === "save" ? "Saving..." : "Save settings"}</Button>
              <p className="text-xs text-muted-foreground">Saving changed settings disconnects this system. You will need to enter the API key again and press Connect.</p>
            </div>

            <form onSubmit={connect} className="space-y-2">
              <Field label="API key" htmlFor={`${id}-key`} hint="Saved encrypted. It is never shown again.">
                <Input id={`${id}-key`} type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={busy !== null}>{busy === "connect" ? "Connecting..." : "Connect"}</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null || !connected} onClick={disconnect}>{busy === "disconnect" ? "Disconnecting..." : "Disconnect"}</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy !== null || !connected} onClick={syncNow}>{busy === "sync" ? "Syncing..." : "Sync now"}</Button>
              </div>
            </form>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">Only the practice owner or an admin can change this connection.</p>
        )}

        <FormError message={error} />
        <div aria-live="polite" className="text-sm">
          {result && <p>{result}</p>}
          {runId && <p className="mt-1"><Link href="/dashboard/patients/import" className="underline underline-offset-4">View import progress</Link></p>}
        </div>
      </CardContent>
    </Card>
  );
}

export function IntegrationSettings({ canEdit }: { canEdit: boolean }) {
  const [items, setItems] = useState<Integration[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<Integration[]>("GET", "/api/integrations").then((res) => {
      if (!live) return;
      if (res.ok) setItems(res.data ?? []); else setLoadError(res.message);
    });
    return () => { live = false; };
  }, []);

  return (
    <div className="space-y-6">
      <div role="note" className="space-y-1 rounded-xl border bg-muted/50 p-4 text-sm">
        <p><strong>ClinicMate reads from your practice management system. It never writes back to it.</strong></p>
        <p className="text-muted-foreground">Records that might match an existing patient go to the review queue instead of creating a duplicate.</p>
        <p className="text-muted-foreground">Only an example system with synthetic data is available at the moment. No real practice software is connected yet.</p>
        <p className="text-muted-foreground">Syncing happens once a day, and when you press Sync now.</p>
      </div>
      {loadError && <FormError message={loadError} />}
      {!items && !loadError && <p role="status" className="text-sm text-muted-foreground">Loading...</p>}
      {items && INTEGRATION_PROVIDERS.map((p) => (
        <ProviderCard key={p} provider={p} initial={items.find((i) => i.provider === p) ?? null} canEdit={canEdit} />
      ))}
    </div>
  );
}
