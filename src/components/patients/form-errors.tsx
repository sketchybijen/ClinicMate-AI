"use client";

/**
 * Per-field form errors.
 *
 * The API already tells us exactly which field failed: `fail()` turns a ZodError into
 * details `[{ path, message }]` (see src/lib/api/response.ts). Until now `errorText` joined those
 * messages into one string and the form printed it at the foot, so the person could not tell which
 * field each message belonged to. This module keeps the path, so a message can sit against its own
 * field and the summary can link to it.
 *
 * A form supplies a FieldMeta map saying, for each API field path, the human label and the DOM id
 * of the control. Paths we have no entry for are not dropped — they fall back to the summary, so a
 * schema change can never silently hide an error.
 */

import { useCallback, useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export interface FieldMeta {
  /** How the field is named to the person; matches the visible <Label>. */
  label: string;
  /** id of the control, so the summary can focus it. */
  id: string;
}
/** Keyed by the API field path, e.g. "patientId" or "preferences.preferredChannel". */
export type FieldMetaMap = Record<string, FieldMeta>;

export interface FormErrors {
  /** Shown above the form: the general failure, or anything we could not attribute to a field. */
  summary: string | null;
  /** API field path -> message. */
  fields: Record<string, string>;
}

export const NO_ERRORS: FormErrors = { summary: null, fields: {} };
export const hasErrors = (e: FormErrors) => Boolean(e.summary) || Object.keys(e.fields).length > 0;

interface Issue { path: string; message: string }

/** The validation issues the API returned, or [] if this was not a validation failure. */
export function fieldIssues(details: unknown): Issue[] {
  if (!Array.isArray(details)) return [];
  return details.filter(
    (x): x is Issue =>
      Boolean(x) && typeof x === "object" && typeof (x as Issue).path === "string" && typeof (x as Issue).message === "string",
  );
}

/**
 * Turn a failed ApiResult into per-field errors.
 *
 * Issues whose path is in `meta` become field errors. Anything else — an unmapped path, or a
 * non-validation failure such as `double_booked` — becomes the summary, so nothing is lost.
 */
export function toFormErrors(
  result: { code: string; message: string; details: unknown },
  meta: FieldMetaMap,
): FormErrors {
  const issues = fieldIssues(result.details);
  if (issues.length === 0) return { summary: result.message, fields: {} };

  const fields: Record<string, string> = {};
  const unmapped: string[] = [];
  for (const issue of issues) {
    // Field errors are keyed on the first mapped ancestor, so an issue on "preferences.channel"
    // lands on the "preferences" control when only that is mapped.
    const key = mappedKey(issue.path, meta);
    if (key) fields[key] ??= issue.message;
    else unmapped.push(issue.message);
  }
  return { summary: unmapped.length ? unmapped.join(" ") : null, fields };
}

function mappedKey(path: string, meta: FieldMetaMap): string | null {
  if (meta[path]) return path;
  const parts = path.split(".");
  for (let i = parts.length - 1; i > 0; i--) {
    const prefix = parts.slice(0, i).join(".");
    if (meta[prefix]) return prefix;
  }
  return null;
}

/** Errors raised in the browser before we call the API, e.g. "choose a patient". */
export const clientErrors = (fields: Record<string, string>): FormErrors => ({ summary: null, fields });

/**
 * Put the keyboard in the first failing control, in the order the form declares its fields rather
 * than the order the API happened to report them.
 */
export function focusFirstError(errors: FormErrors, meta: FieldMetaMap): void {
  if (typeof document === "undefined") return;
  for (const path of Object.keys(meta)) {
    if (!errors.fields[path]) continue;
    const el = document.getElementById(meta[path].id);
    if (el instanceof HTMLElement) {
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    return;
  }
}

/**
 * The box above the form listing every field that needs attention, each one a button that focuses
 * it. This is what makes a long form usable with a keyboard or a screen reader: the person is told
 * what failed and taken straight there, instead of hunting for red borders.
 */
export function ErrorSummary({ errors, meta, className }: { errors: FormErrors; meta: FieldMetaMap; className?: string }) {
  const listed = useMemo(
    () => Object.keys(meta).filter((path) => errors.fields[path]).map((path) => ({ path, ...meta[path], message: errors.fields[path] })),
    [errors, meta],
  );
  if (!hasErrors(errors)) return null;

  const count = listed.length;
  return (
    <div
      role="alert"
      className={cn("space-y-1.5 rounded-lg border border-destructive/50 bg-destructive/5 px-3 py-2 text-sm", className)}
    >
      <p className="font-medium text-destructive">
        {count === 0
          ? "This could not be saved"
          : count === 1
            ? "1 field needs your attention"
            : `${count} fields need your attention`}
      </p>
      {count > 0 && (
        <ul className="space-y-0.5">
          {listed.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                className="text-left underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                onClick={() => {
                  const el = document.getElementById(f.id);
                  if (el instanceof HTMLElement) {
                    el.focus({ preventScroll: true });
                    el.scrollIntoView({ block: "center", behavior: "smooth" });
                  }
                }}
              >
                <span className="font-medium">{f.label}</span> — {f.message}
              </button>
            </li>
          ))}
        </ul>
      )}
      {errors.summary && <p className="text-muted-foreground">{errors.summary}</p>}
    </div>
  );
}

/**
 * Form error state plus the handful of helpers a form needs, so each form does not re-implement
 * "clear the error when the person starts fixing it".
 */
export function useFormErrors(meta: FieldMetaMap) {
  const [errors, setErrors] = useState<FormErrors>(NO_ERRORS);

  const fail = useCallback(
    (next: FormErrors) => {
      setErrors(next);
      focusFirstError(next, meta);
    },
    [meta],
  );

  return {
    errors,
    /** Message for one field, for <Field error=...>. */
    errorFor: (path: string) => errors.fields[path],
    /** Report a failed API call. */
    failFromApi: (result: { code: string; message: string; details: unknown }) => fail(toFormErrors(result, meta)),
    /** Report checks we made in the browser. */
    failWith: (fields: Record<string, string>) => fail(clientErrors(fields)),
    /** A plain message with no field attached. */
    failSummary: (message: string) => fail({ summary: message, fields: {} }),
    clear: () => setErrors(NO_ERRORS),
    /** Drop one field's error as soon as the person edits it. */
    clearField: (path: string) =>
      setErrors((prev) => {
        if (!prev.fields[path]) return prev;
        const { [path]: _removed, ...rest } = prev.fields;
        return { ...prev, fields: rest };
      }),
  };
}
