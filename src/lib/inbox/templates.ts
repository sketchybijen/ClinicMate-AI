/**
 * Message templates: placeholder rendering. Pure.
 *
 * Placeholders look like {{first_name}}. Only a small fixed set is known; anything else is left in
 * the text and reported, so a message is never sent with a half-filled template by accident.
 */
export const TEMPLATE_PLACEHOLDERS = ["first_name", "full_name", "practice_name"] as const;
export type TemplateVars = Partial<Record<(typeof TEMPLATE_PLACEHOLDERS)[number], string | null | undefined>>;

const PATTERN = /\{\{\s*([a-z_]+)\s*\}\}/gi;

export function renderTemplate(text: string, vars: TemplateVars): { text: string; unresolved: string[] } {
  const unresolved = new Set<string>();
  const out = text.replace(PATTERN, (whole, raw: string) => {
    const key = raw.toLowerCase();
    const value = (TEMPLATE_PLACEHOLDERS as readonly string[]).includes(key) ? vars[key as keyof TemplateVars] : undefined;
    if (value == null || String(value).trim() === "") { unresolved.add(key); return whole; }
    return String(value).trim();
  });
  return { text: out, unresolved: [...unresolved] };
}

/** Placeholders written in a template that we do not know about (shown to the person editing it). */
export function unknownPlaceholders(text: string): string[] {
  return [...new Set([...text.matchAll(PATTERN)].map((m) => m[1].toLowerCase()).filter((k) => !(TEMPLATE_PLACEHOLDERS as readonly string[]).includes(k)))];
}
