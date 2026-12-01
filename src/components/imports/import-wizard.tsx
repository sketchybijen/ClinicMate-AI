"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { api, errorText, formatDateTime, inputClass } from "@/components/patients/api";
import { Field, FormError } from "@/components/patients/shared";
import { IMPORT_FIELDS, FIELD_LABELS, MAX_CSV_BYTES, type ImportField } from "@/lib/imports/csv";

type Mapping = Partial<Record<ImportField, number>>;
interface Preview {
  fileName: string; hasHeaderRow: boolean; headers: string[]; mapping: Mapping; totalRows: number; importableRows: number;
  sample: { rowNumber: number; values: Record<ImportField, string | null | undefined>; problems: string[] }[];
  problems: { row: number; problems: string[] }[]; problemCount: number;
}
export interface ImportRun {
  id: string; fileName: string; status: string; totalRows: number; processedRows: number; created: number; linked: number;
  review: number; failed: number; errors: { row: number; error: string }[]; startedAt: string | null; finishedAt: string | null; createdAt: string;
}

const ACTIVE = ["pending", "running"];
const POLL_MS = 2000;
const POLL_LIMIT_MS = 5 * 60 * 1000;
const NOT_IMPORTED = "";

export function RunSummary({ run }: { run: ImportRun }) {
  const items: [string, string | number][] = [
    ["Processed", `${run.processedRows} of ${run.totalRows}`], ["Created", run.created], ["Linked to existing", run.linked],
    ["Needs review", run.review], ["Failed", run.failed],
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
      {items.map(([k, v]) => (
        <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="font-medium">{v}</dd></div>
      ))}
    </dl>
  );
}

export function ImportWizard({ onFinished }: { onFinished?: () => void }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [fileName, setFileName] = useState("");
  const [csv, setCsv] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<ImportRun | null>(null);
  const [skipped, setSkipped] = useState<{ row: number; problems: string[] }[]>([]);
  const [timedOut, setTimedOut] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const requestPreview = useCallback(async (text: string, name: string, map?: Mapping) => {
    setBusy(true); setError(null);
    const r = await api<Preview>("POST", "/api/imports/preview", { fileName: name, csv: text, ...(map ? { mapping: map } : {}) });
    setBusy(false);
    if (!r.ok) { setError(errorText(r)); return; }
    setPreview(r.data); setMapping(r.data.mapping); setStep(2);
  }, []);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const f = input.files?.[0];
    setError(null);
    if (!f) return;
    if (!f.name.toLowerCase().endsWith(".csv")) { setError("Choose a file ending in .csv."); input.value = ""; return; }
    if (f.size > MAX_CSV_BYTES) { setError("That file is over 5 MB. Split it into smaller files and import them one at a time."); input.value = ""; return; }
    if (f.size < 1) { setError("That file is empty."); input.value = ""; return; }
    let text: string;
    try { text = await f.text(); } catch { setError("That file could not be read."); return; }
    setFileName(f.name); setCsv(text);
    await requestPreview(text, f.name);
  }

  function changeMapping(field: ImportField, value: string) {
    const next = { ...mapping };
    if (value === NOT_IMPORTED) delete next[field]; else next[field] = Number(value);
    setMapping(next);
    void requestPreview(csv, fileName, next);
  }

  function poll(id: string, startedAt: number) {
    timer.current = setTimeout(async () => {
      const r = await api<ImportRun>("GET", `/api/imports/${id}`);
      if (r.ok) {
        setRun(r.data);
        if (!ACTIVE.includes(r.data.status)) { onFinished?.(); return; }
      }
      if (Date.now() - startedAt > POLL_LIMIT_MS) { setTimedOut(true); return; }
      poll(id, startedAt);
    }, POLL_MS);
  }

  async function start() {
    setBusy(true); setError(null);
    const r = await api<{ run: ImportRun; skipped: { row: number; problems: string[] }[] }>("POST", "/api/imports", { fileName, csv, mapping });
    setBusy(false);
    if (!r.ok) { setError(errorText(r)); return; }
    setRun(r.data.run); setSkipped(r.data.skipped ?? []); setStep(3);
    if (ACTIVE.includes(r.data.run.status)) poll(r.data.run.id, Date.now()); else onFinished?.();
  }

  function again() {
    if (timer.current) clearTimeout(timer.current);
    setStep(1); setPreview(null); setCsv(""); setFileName(""); setRun(null); setSkipped([]); setTimedOut(false); setError(null);
  }

  const done = run && !ACTIVE.includes(run.status);
  const stepLabels = ["Choose file", "Check columns", "Import"];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Import patients from a CSV file</CardTitle>
        <ol className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Steps">
          {stepLabels.map((l, i) => (
            <li key={l} aria-current={step === i + 1 ? "step" : undefined} className={step === i + 1 ? "font-semibold" : "text-muted-foreground"}>
              Step {i + 1} of 3: {l}{step === i + 1 ? " (current)" : step > i + 1 ? " (done)" : ""}
            </li>
          ))}
        </ol>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1 rounded-lg border border-warning bg-warning/20 px-4 py-3 text-sm font-medium">
          <p>Imported contact details are never consent to send marketing or recall messages.</p>
          <p>Rows that might be an existing patient are sent to the review queue instead of creating a duplicate.</p>
        </div>
        <FormError message={error} />

        {step === 1 && (
          <Field label="CSV file" htmlFor="import-file" hint="A .csv file up to 5 MB. Nothing is saved until you confirm on the next step.">
            <input id="import-file" type="file" accept=".csv,text/csv" disabled={busy} onChange={onFile} className={inputClass + " h-auto py-1.5"} />
          </Field>
        )}
        {busy && step === 1 && <p role="status" className="text-sm text-muted-foreground">Reading file...</p>}

        {step === 2 && preview && (
          <div className="space-y-5">
            <p className="text-sm text-muted-foreground">File: <span className="font-medium text-foreground">{fileName}</span></p>
            <fieldset className="space-y-3" disabled={busy}>
              <legend className="text-sm font-medium">Which column holds each detail?</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {IMPORT_FIELDS.map((f) => (
                  <Field key={f} label={FIELD_LABELS[f]} htmlFor={`map-${f}`}>
                    <select id={`map-${f}`} className={inputClass} value={mapping[f] === undefined ? NOT_IMPORTED : String(mapping[f])} onChange={(e) => changeMapping(f, e.target.value)}>
                      <option value={NOT_IMPORTED}>Not imported</option>
                      {preview.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                    </select>
                  </Field>
                ))}
              </div>
            </fieldset>
            <p role="status" aria-live="polite" className="text-sm">
              <span className="font-medium">{preview.totalRows}</span> rows in the file, <span className="font-medium">{preview.importableRows}</span> can be imported
              {busy ? " (updating...)" : ""}.
            </p>

            <div>
              <h3 className="mb-1 text-sm font-medium">First {Math.min(preview.sample.length, 5)} rows as read</h3>
              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th scope="col" className="px-3 py-2 font-medium">Row</th>
                      {IMPORT_FIELDS.map((f) => <th key={f} scope="col" className="px-3 py-2 font-medium">{FIELD_LABELS[f]}</th>)}
                      <th scope="col" className="px-3 py-2 font-medium">Problems</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {preview.sample.slice(0, 5).map((s) => (
                      <tr key={s.rowNumber}>
                        <td className="px-3 py-2">{s.rowNumber}</td>
                        {IMPORT_FIELDS.map((f) => <td key={f} className="px-3 py-2 text-muted-foreground">{s.values[f] ?? ""}</td>)}
                        <td className="px-3 py-2">{s.problems.length ? s.problems.join("; ") : "None"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {preview.problemCount > 0 && (
              <div>
                <h3 className="mb-1 text-sm font-medium">Rows with problems ({preview.problemCount}). These rows will be skipped.</h3>
                <ul className="max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm">
                  {preview.problems.map((p) => <li key={p.row}>Row {p.row}: {p.problems.join("; ")}</li>)}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={again}>Choose a different file</Button>
              <Button type="button" disabled={busy || preview.importableRows === 0} onClick={start}>
                Import {preview.importableRows} {preview.importableRows === 1 ? "row" : "rows"}
              </Button>
            </div>
          </div>
        )}

        {step === 3 && run && (
          <div className="space-y-4">
            <div role="status" aria-live="polite" className="space-y-2">
              <p className="text-sm font-medium">
                {done ? `Import ${run.status}.` : `Import ${run.status}: ${run.processedRows} of ${run.totalRows} rows processed...`}
              </p>
              <progress className="w-full" max={Math.max(run.totalRows, 1)} value={run.processedRows} aria-label="Import progress" />
              <RunSummary run={run} />
            </div>
            {timedOut && <p role="alert" className="text-sm text-destructive">This is taking longer than expected. Progress is no longer updating here; check Recent imports below later.</p>}
            {skipped.length > 0 && <p className="text-sm text-muted-foreground">{skipped.length} rows were skipped before the import started because of problems.</p>}
            {done && (
              <>
                {run.errors.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-5 text-sm">{run.errors.slice(0, 20).map((e) => <li key={e.row}>Row {e.row}: {e.error}</li>)}</ul>
                )}
                <div className="flex flex-wrap gap-2">
                  {run.review > 0 && <Button nativeButton={false} render={<Link href="/dashboard/patients/reviews" />}>Review {run.review} possible {run.review === 1 ? "match" : "matches"}</Button>}
                  <Button variant="outline" nativeButton={false} render={<Link href="/dashboard/patients" />}>Go to patients</Button>
                  <Button variant="outline" onClick={again}>Import another file</Button>
                </div>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function RecentImports({ refreshKey }: { refreshKey: number }) {
  const [runs, setRuns] = useState<ImportRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api<ImportRun[]>("GET", "/api/imports?limit=10").then((r) => {
      if (!live) return;
      if (r.ok) { setRuns(r.data); setError(null); } else setError(errorText(r));
    });
    return () => { live = false; };
  }, [refreshKey]);

  return (
    <Card>
      <CardHeader><CardTitle>Recent imports</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <FormError message={error} />
        {runs === null && !error && <p className="text-sm text-muted-foreground">Loading...</p>}
        {runs?.length === 0 && <p className="text-sm text-muted-foreground">No imports yet.</p>}
        <ul className="divide-y">
          {runs?.map((r) => (
            <li key={r.id} className="space-y-1 py-3 text-sm">
              <p><span className="font-medium">{r.fileName}</span> <span className="text-muted-foreground">on {formatDateTime(r.createdAt)}. Status: {r.status}.</span></p>
              <RunSummary run={r} />
              {r.errors.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-muted-foreground">{r.errors.length} rows with errors</summary>
                  <ul className="mt-1 list-disc pl-5">{r.errors.slice(0, 50).map((e) => <li key={e.row}>Row {e.row}: {e.error}</li>)}</ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
