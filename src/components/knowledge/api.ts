"use client";

/** Shapes returned by /api/knowledge, and a small fetch helper that turns API errors into messages. */
export interface Flags { id: string; status: "draft" | "published"; hasPendingChanges: boolean; isNew: boolean; updated_at: string; published_at: string | null }
export interface ServiceView extends Flags { name: string; category: string | null; description: string | null; price_cents: number | null; price_is_from: boolean; duration_minutes: number | null; additional_info: string | null; keywords: string | null; is_active: boolean }
export interface FaqView extends Flags { question: string; answer: string; keywords: string | null; is_active: boolean }
export interface EntryView extends Flags { kind: "info" | "promotion" | "instruction"; title: string; body: string; keywords: string | null; expires_on: string | null; is_active: boolean }

export interface Issue { level: "error" | "warning"; section: string; id?: string; label: string; message: string }

export interface KnowledgeData {
  business: Record<string, unknown>;
  policies: Record<string, string | null>;
  services: ServiceView[];
  faqs: FaqView[];
  entries: EntryView[];
  publish: { version: number; publishedAt: string | null; lastUpdatedAt: string | null; pending: { services: number; faqs: number; entries: number; businessAndPolicies: boolean; total: number } };
  validation: { errors: Issue[]; warnings: Issue[]; canPublish: boolean };
  canEdit: boolean;
  role: string;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; fields: string[] };

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = await res.json().catch(() => null);
    if (res.ok) return { ok: true, data: json?.data as T };
    const details: { message: string }[] | undefined = json?.error?.details;
    return { ok: false, message: json?.error?.message ?? "Something went wrong", fields: details?.map((d) => d.message) ?? [] };
  } catch {
    return { ok: false, message: "Could not reach the server. Check your connection and try again.", fields: [] };
  }
}

export const errorText = (r: { message: string; fields: string[] }) => (r.fields.length ? r.fields.join(" ") : r.message);

export const formatWhen = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso)) : "never";
