"use client";

/** Fetch helper for the patient CRM routes: turns the standard { data } / { error } envelope into a result. */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string; details: unknown };

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    if (res.ok) return { ok: true, data: json?.data as T };
    return { ok: false, status: res.status, code: json?.error?.code ?? "error", message: json?.error?.message ?? "Something went wrong", details: json?.error?.details };
  } catch {
    return { ok: false, status: 0, code: "network", message: "Could not reach the server. Check your connection and try again.", details: undefined };
  }
}

/** Validation errors come back as details [{path, message}]; show those, else the general message. */
export function errorText(r: { message: string; details: unknown }): string {
  const d = r.details;
  if (Array.isArray(d) && d.length && d.every((x) => x && typeof x === "object" && "message" in x)) {
    return d.map((x: { message: string }) => x.message).join(" ");
  }
  return r.message;
}

export const formatDateTime = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "never";
export const formatDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso.length === 10 ? `${iso}T00:00:00` : iso)) : "";

const invalidRing = "aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40";
export const inputClass = `h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 ${invalidRing}`;
export const textareaClass = `min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60 ${invalidRing}`;
