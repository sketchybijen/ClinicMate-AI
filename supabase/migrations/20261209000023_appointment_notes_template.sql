-- ---------------------------------------------------------------------------
-- Appointment notes template (UI/UX backlog 1.3)
--
-- One template per practice, not one per appointment type: the agreed model is a single global
-- template the practice edits in settings. It is pre-filled into the notes field when a new
-- appointment form opens, so every appointment is written up the same way.
--
-- null means "never customised": the application falls back to the built-in default in
-- src/lib/appointments/notes-template.ts. That keeps the default editable without a migration, and
-- lets a practice reset to it. An empty string is a deliberate "no template at all" and is kept
-- distinct from null.
--
-- Editing it needs practice.manage, which is what the existing practice_settings_update policy
-- enforces: row-level policies cannot vary by column, so this column inherits that rule. Today
-- that is the organisation owner and the practice manager.
--
-- The notes field is administrative, not clinical — the form says so — and the template must not
-- invite clinical detail. The default wording in the application reflects that.
-- ---------------------------------------------------------------------------

alter table public.practice_settings
  add column appointment_notes_template text
    check (appointment_notes_template is null or char_length(appointment_notes_template) <= 2000);

-- Column grants on this table are an explicit allow-list (see migration 20261202000014), so the
-- new column has to be named or no browser session can write it.
grant update (appointment_notes_template) on public.practice_settings to authenticated;
