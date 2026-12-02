"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { api, textareaClass } from "@/components/patients/api";
import { Field } from "@/components/patients/shared";
import { ErrorSummary, useFormErrors, type FieldMetaMap } from "@/components/patients/form-errors";
import {
  DEFAULT_APPOINTMENT_NOTES_TEMPLATE,
  MAX_NOTES_TEMPLATE_LENGTH,
  notesTemplateFor,
} from "@/lib/appointments/notes-template";

const FIELDS: FieldMetaMap = {
  "settings.appointmentNotesTemplate": { label: "Appointment notes template", id: "notes-template" },
};

/**
 * Edits the practice's one global appointment notes template.
 *
 * `stored` is null when the practice has never customised it, in which case the box shows the
 * built-in default and "Reset to the default" is unavailable. Saving an empty box is a deliberate
 * choice to have no template, which is kept distinct from never having set one.
 */
export function AppointmentNotesTemplateForm({ stored }: { stored: string | null }) {
  const [value, setValue] = useState(() => notesTemplateFor(stored));
  const [saved, setSaved] = useState<string | null>(stored);
  const [busy, setBusy] = useState(false);
  const { errors, errorFor, failFromApi, clear, clearField } = useFormErrors(FIELDS);

  const isDefault = value === DEFAULT_APPOINTMENT_NOTES_TEMPLATE;
  const dirty = value !== notesTemplateFor(saved);

  async function save(next: string | null) {
    setBusy(true);
    clear();
    const res = await api("PATCH", "/api/settings", { settings: { appointmentNotesTemplate: next } });
    setBusy(false);
    if (!res.ok) {
      failFromApi(res);
      return;
    }
    setSaved(next);
    setValue(notesTemplateFor(next));
    toast.success(next === null ? "Template reset to the default" : "Template saved");
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save(value);
      }}
    >
      <ErrorSummary errors={errors} meta={FIELDS} />
      <Field
        label="Appointment notes template"
        htmlFor="notes-template"
        error={errorFor("settings.appointmentNotesTemplate")}
        hint="Pre-filled into the notes box when someone books an appointment. Keep it administrative: clinical details belong in your practice system."
      >
        <textarea
          id="notes-template"
          className={textareaClass}
          rows={6}
          maxLength={MAX_NOTES_TEMPLATE_LENGTH}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            clearField("settings.appointmentNotesTemplate");
          }}
        />
      </Field>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {saved === null
          ? "Using the built-in default."
          : saved === ""
            ? "No template: the notes box starts empty."
            : "Using your practice's template."}
        {" "}
        Changing this does not alter appointments already booked, and it never overwrites notes
        somebody has started typing.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !dirty}>
          {busy ? "Saving…" : "Save template"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || (saved === null && isDefault)}
          onClick={() => void save(null)}
        >
          Reset to the default
        </Button>
      </div>
    </form>
  );
}
