/**
 * The appointment notes template (UI/UX backlog 1.3).
 *
 * One global template per practice, pre-filled into the notes field so every appointment is
 * written up the same way. The practice edits it in settings; until it does, this default applies.
 *
 * The notes field is administrative, not clinical — the booking form says as much — so the default
 * prompts for what reception needs to hand over, and deliberately does not invite a diagnosis or a
 * treatment plan. Those belong in the practice's clinical system.
 */

export const MAX_NOTES_TEMPLATE_LENGTH = 2000;

export const DEFAULT_APPOINTMENT_NOTES_TEMPLATE = [
  "Reason for visit:",
  "Booked by:",
  "Anything the patient asked us to note:",
  "Access or communication needs:",
].join("\n");

/**
 * What to pre-fill for a practice.
 *
 * `null` means the practice has never customised the template, so the default applies. An empty
 * string is a deliberate choice to have no template, and is honoured as such.
 */
export function notesTemplateFor(stored: string | null | undefined): string {
  return stored ?? DEFAULT_APPOINTMENT_NOTES_TEMPLATE;
}

/**
 * Whether the notes field still holds exactly what we pre-filled.
 *
 * Used to decide if it is safe to replace: if the person has typed anything, their text wins and
 * the template is never applied over it.
 */
export function isUntouchedTemplate(current: string, applied: string): boolean {
  return current.trim() === applied.trim();
}
