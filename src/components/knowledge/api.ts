"use client";

/** A small fetch helper that turns API errors into messages, plus date formatting. */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; fields: string[]; code: string | null };

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    if (res.ok) return { ok: true, data: json?.data as T };
    const details: { message: string }[] | undefined = Array.isArray(json?.error?.details) ? json.error.details : undefined;
    return { ok: false, message: json?.error?.message ?? "Something went wrong", fields: details?.map((d) => d.message) ?? [], code: json?.error?.code ?? null };
  } catch {
    return { ok: false, message: "Could not reach the server. Check your connection and try again.", fields: [], code: null };
  }
}

export const errorText = (r: { message: string; fields: string[] }) => (r.fields.length ? r.fields.join(" ") : r.message);

export const formatWhen = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "never";

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(`${iso.slice(0, 10)}T12:00:00Z`)) : "";

/** Blank form values become null so the API clears the field instead of storing "". */
export const blankToNull = (v: FormDataEntryValue | null | undefined) => {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? null : s;
};
