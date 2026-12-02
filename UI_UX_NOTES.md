# UI / UX notes — backlog

Captured ideas for the booking and practitioner experience. Nothing here is built or scoped yet;
this is the list we triage from before picking what to develop. Each item records the intent, where
it lands in the current code, and the open questions that need an answer before it can be built.

Status key: **Open** = captured only. **Ready** = decided, safe to build. **Bug** = broken today.
**Done** = built; the note is kept as the record of why.

---

## 1. New appointment form — pickers instead of free text

Files: [new-appointment-dialog.tsx](src/components/calendar/new-appointment-dialog.tsx),
[appointments.ts](src/lib/validation/appointments.ts)

### 1a. Appointment type must be a dropdown — **Done**

The dialog renders appointment type as a free-text `Input` with the placeholder
"e.g. Check-up, Hygiene visit" ([new-appointment-dialog.tsx:117](src/components/calendar/new-appointment-dialog.tsx#L117)),
but both the API schema and the database constrain it to a fixed list:

`check_up` · `hygiene` · `consultation` · `treatment` · `emergency` · `follow_up` · `other`

(`APPOINTMENT_TYPES` in [appointments.ts:3](src/lib/validation/appointments.ts#L3); matching
`check` constraint in [20261205000019_appointments.sql:42](supabase/migrations/20261205000019_appointments.sql#L42).)

So anything a receptionist actually types — "Check-up", "Hygiene visit" — is rejected. This is not
just a polish item: the form is unusable unless you type the raw enum value. Replace with a
`<select>` over `APPOINTMENT_TYPES` with human labels, same pattern as the existing Location and
Practitioner selects.

Open: do we need a display-label map (`check_up` → "Check-up") exported alongside the enum, the way
`ROLE_LABELS` sits next to `ROLES`? Likely yes, and the calendar and detail dialog should use it too.

### 1b. Patient selection as a dropdown — **Open**

Today it is a type-ahead search box: 2 characters minimum, 250ms debounce, hits rendered as a list
of buttons. Request is for it to behave as a dropdown.

Open — needs a decision, because "dropdown" could mean two different things:
- A **combobox**: still search-backed, but presented as a proper dropdown with keyboard navigation
  (arrow keys, Enter to select, Escape to close) and ARIA roles. Keeps working at 10,000 patients.
- A **plain select** listing patients. Only viable for a small practice; will not scale and loses search.

Recommendation is the combobox. Base UI (`@base-ui/react`, already a dependency) has a primitive for
this, so it would also fix the current keyboard accessibility gap.

### 1c. Notes need a pre-filled field template — **Open**

Free-text notes produce inconsistent records. Request is a template pre-filled into the notes field
so every appointment is written up the same way.

Open:
- Is the template global, per appointment type, or per practice? Per appointment type seems most
  useful (an emergency and a hygiene visit want different prompts) but is more to build.
- Is it editable by the practice (a settings screen) or hard-coded to start with?
- Does selecting a different appointment type re-apply the template, and what happens to text the
  user has already typed? Needs a rule — probably only auto-fill while the field is untouched.

Note there is a `templates.manage` permission already defined in
[permissions.ts](src/lib/auth/permissions.ts), so a practice-editable template has a home.

---

## 2. Richer appointment fields — **Open**

Expand what is captured at booking so the record is consistent and surfaces what the practitioner
needs to see at a glance. Fields requested:

| Field | Purpose | Likely shape |
| --- | --- | --- |
| Patient's common problem / presenting complaint | The reason they are coming in | Short text, or select + text |
| Upsell opportunities from the chat so far | Carried over from the conversation | Multi-select or text, ideally AI-suggested from the thread |
| Other diseases to mention | Clinical context to raise in the chair | Text / tag list |
| Vulnerable habits | e.g. smoking, grinding, sugar — flags for the practitioner | Tag list from a fixed vocabulary |
| Booked online or walk-in? | Channel of origin | Select: online / walk-in / phone / WhatsApp? |
| Free-form notes | Everything the structured fields do not cover | Textarea, kept at the end of the form |

The point of the structured fields is twofold: consistency of the record, and **drawing the
practitioner's attention** to things in their own view. So each field needs a decision about how it
renders in the practitioner's appointment view — a flag, a chip, a warning banner — not just where
it is stored.

Open:
- Each of these is a schema change: new columns on `appointments` (migration + RLS column grants,
  which are explicit in [20261205000019_appointments.sql:120-122](supabase/migrations/20261205000019_appointments.sql#L120-L122)),
  plus the zod schemas, the API routes and the detail dialog. Needs sequencing.
- Some of this is clinical data about a patient, not about one appointment. "Other diseases" and
  "vulnerable habits" plausibly belong on the patient record and should be *shown* on the
  appointment rather than re-entered each time. Worth deciding per field — re-typing them per
  appointment risks contradictory records.
- Data protection: habits and diseases are special-category health data under UK GDPR. Whatever we
  add needs to be reflected in [DATA_PROTECTION.md](DATA_PROTECTION.md) and in the retention /
  export paths, and probably restricted to `documents.clinical`-style permission rather than visible
  to all staff.
- "Upsell opportunities from the chat" — is this AI-extracted from the conversation thread, or typed
  by whoever books? AI-extracted is the interesting version and ties into the existing inbox, but it
  needs a review step; we should not put an unreviewed AI suggestion in front of a clinician as fact.
- Which of these are required vs optional? A long required form will slow reception down on the phone.
- Does a booking made by the patient online (not by staff) fill these in at all, or do they stay empty
  until someone triages the request?

---

## 3. Practitioner dashboard with role-level security — **Open**

A dashboard scoped to the signed-in practitioner. Requested contents:

- **Their schedule** — today / this week, their appointments only.
- **Their open items** — what needs action from them. Needs defining: unreviewed knowledge items
  (dentists hold `knowledge.clinical_review`), documents to sign off, follow-ups to book, incomplete
  appointment notes?
- **Their performance so far** — needs defining: appointments completed, no-show rate, utilisation of
  their diary, treatment value?
- **Their feedback** — patient feedback about them. There is no feedback capture in the product
  today, so this is a feature in itself, not just a dashboard panel.

Where it fits: routes live under [src/app/dashboard/](src/app/dashboard/) (calendar, inbox,
patients, tasks, documents, knowledge, settings, audit, simulator). This would be a new section.

Security: roles are already modelled — `organisation_owner`, `practice_manager`, `dentist`,
`receptionist`, `admin_staff` with a permission matrix in
[permissions.ts](src/lib/auth/permissions.ts), enforced in the database via RLS
(`has_practice_permission`). The link from a login to a practitioner exists: `practitioners.userId`
([appointments validation](src/lib/validation/appointments.ts)).

Open:
- "Role-level security" here means **row**-level, not just role-level: a dentist must see their own
  schedule and performance, not a colleague's. That is a new RLS predicate (own practitioner row),
  not a new permission, and it must be enforced in the database — hiding panels in the UI is not
  access control.
- Can a practice manager or owner see a practitioner's dashboard? Almost certainly yes for
  scheduling, but performance and feedback are sensitive — that is an employment-data question, not
  just a product one. Needs an explicit decision per panel.
- Performance metrics need definitions agreed before anything is built, or we will ship numbers
  nobody trusts. Which metric, over what window, excluding what?
- Feedback: where does it come from (post-appointment WhatsApp? email via Resend?), is it
  attributable or anonymous, and can a practitioner see individual comments or only aggregates?
- New permissions likely needed, e.g. `performance.view_own` / `performance.view_all`. Adding to
  `PERMISSIONS` means a migration too — the typed list mirrors seeded database tables, and
  `tests/db/tenancy.test.ts` fails if they drift.

---

## Cross-cutting questions

1. **Sequencing.** Item 1a is a live bug and small — worth doing first regardless. 1b and 1c are
   contained UI work. Item 2 is a schema + API + UI change. Item 3 is a feature area of its own
   (and depends on feedback capture existing at all).
2. **Where the new appointment fields surface.** Booking form, calendar hover, appointment detail
   dialog, practitioner dashboard — each addition needs a home in all of them or it will be captured
   and never read.
3. **Clinical vs operational data.** Several item-2 fields are health data. Decide once, up front,
   which role sees what, rather than per field later.

---

# Second pass

## 4. Patient creation form is too thin — **Open**

Files: [patients.ts](src/lib/validation/patients.ts),
[20261201000012_patients_crm.sql](supabase/migrations/20261201000012_patients_crm.sql)

`patientCreateSchema` currently takes: first name, last name, preferred name, date of birth,
mobile, phone, email, status. That is it. The goal is a richer record at the point of creation so
the practice builds lead-gen and demographic data it can later use to sell other products and
services to the patient.

Two asks bundled here:

- **Pre-fill / share fields with the appointment form.** The fields from note 2 (presenting
  complaint, habits, other conditions, channel) should be available here too, so a patient created
  during booking does not have to be enriched twice. This argues for deciding note 2's
  "patient-level vs appointment-level" split *before* building either form — see note 2's open
  questions. A shared field-group component, used by both forms, is probably the shape.
- **Demographics.** See note 5.

Open:
- How much of this is required at creation vs filled in progressively? Reception creating a patient
  mid-phone-call cannot complete a long form. A short create plus a prompted "complete this profile"
  path is likely better than one long form, and better for data quality too.
- Commercial intent ("oversell other products / services") and marketing use of this data is a
  lawful-basis question, not only a product one — see note 5.

## 5. Patient demographics, including special-category fields — **Open**

Request: capture most demographic fields, including religion, for GDPR reasons and monitoring.

Worth being precise about what the two purposes are, because they pull in opposite directions:

- **Equality monitoring** (who the practice serves across ethnicity, religion, disability, sex,
  sexual orientation) — a recognised, defensible purpose. Convention is that these are optional,
  self-declared, always include "prefer not to say", are collected from the patient rather than
  guessed by staff, and are reported in aggregate only.
- **Marketing / upsell segmentation** — using the same fields to target the patient commercially.

Religion, ethnicity, health and sexual orientation are **special-category data** under UK GDPR
(Article 9). They need a condition for processing beyond ordinary consent, and using them for
commercial targeting is a materially harder case to make than using them for monitoring. The safe
design is to collect them under a monitoring purpose, keep them out of the segmentation that drives
marketing, and say so in [DATA_PROTECTION.md](DATA_PROTECTION.md).

Open:
- Agreed field list and value sets. Recommend the ONS / NHS standard categories rather than
  inventing our own, so the monitoring output is comparable to anything else the practice reports.
- Every one of these fields needs "prefer not to say" as a real stored value, distinct from null.
- Who can see them? Probably aggregate-only for most roles. Needs deciding alongside note 2's
  clinical-data question.
- Does the patient self-serve these (a form they fill in) or does staff key them in? Self-declared
  is both better data and a better legal position.
- [DATA_PROTECTION.md](DATA_PROTECTION.md), the export path and the retention policy all need
  updating as part of whatever we build. That is part of the work, not a follow-up.

## 6. Patient source and multi-source touchpoints — **Open / partly exists**

`patients.source` already exists, constrained to `whatsapp`, `manual`, `csv_import`, `pms_sync`
([patients_crm.sql:53](supabase/migrations/20261201000012_patients_crm.sql#L53)). Note that this
records *how the record got into ClinicMate*, not *where the patient came from commercially* —
different questions, and conflating them will produce useless reporting.

`leads.source` is closer to the marketing meaning: `whatsapp`, `phone`, `walk_in`, `website`,
`referral`, `manual`, `other` ([patients_crm.sql:180](supabase/migrations/20261201000012_patients_crm.sql#L180)).
There is also a `lead_activities` table, which is the natural home for touchpoints.

Phase 2 ask: multi-source logs — every touchpoint across our lead-gen sources, per patient.

Open:
- Decide the vocabulary once: acquisition source (where they came from), record source (how the row
  was created), and per-touchpoint channel are three separate things. Agree names before building.
- First touch vs last touch vs full path — a touchpoint log only pays off if we decide what question
  it answers. Attribution model needed.
- Does `lead_activities` extend to cover this, or does it need a table that survives the lead
  becoming a patient? Lead and patient records are separate today, which risks the touchpoint
  history being stranded on the lead after conversion. Worth checking.

## 7. Patient lifetime value — **Open**

Request: see what we earn per customer, and the potential. Payments are not in the product yet, so
for now this is a free/manual field, to be paired with real payment data later. Also: record which
products or treatments were used or proposed for the patient.

Open:
- A manually entered LTV number will be wrong within a week and nobody will update it. Two
  alternatives worth weighing before building a free field: derive a figure from completed
  appointments against a per-treatment price list, or label the field explicitly as "estimated
  value, staff entered, as at <date>" so it is never mistaken for a real figure. The latter if we
  want something this week; the price-list version is the real answer.
- "Potential" is a different number from realised value — proposed but not accepted treatment. That
  falls out of the proposed-products list naturally, if each proposal carries a price and a status
  (proposed / accepted / declined / done). Suggest modelling that list properly rather than keeping
  two free-text value fields.
- Does a treatment / product catalogue exist per practice? No sign of one. If LTV and proposals are
  to be more than free text, that catalogue is the prerequisite.
- Who sees patient value? Commercially sensitive, and arguably should not be visible in the chair.

## 8. Appointments — new / retained / loyal, and calendar analytics — **Open**

Mark and colour each appointment by the patient's relationship stage: new, retained, loyal. Use it
to show visually how full the calendar is, plus how many new patients arrive each week and from
which sources.

Open:
- Define the three stages so they can be computed, not judged: new = first appointment; retained =
  returned within N months; loyal = M+ completed appointments, or active for Y years. Needs agreed
  thresholds, and they should be derived rather than hand-set per patient, or they will rot.
- Colour is already used on the calendar for the practitioner (`practitioners.colour`,
  [appointments.sql:20](supabase/migrations/20261205000019_appointments.sql#L20)). Two colour
  encodings on one block will fight. Options: practitioner keeps the block colour and stage becomes
  a border / chip / icon, or the user chooses which encoding the calendar uses. Either way it must
  not rely on colour alone — a colour-blind user and a greyscale print both need the label.
- "How full the calendar is" is a utilisation metric and needs a denominator: practitioner working
  hours per location. Not modelled anywhere I can see, so that is a prerequisite — see note 10.
- New patients per week by source depends on note 6's vocabulary being settled first.

## 9. Tasks — type dropdown, patient link, staff link — **Open / mostly exists**

Files: [src/app/dashboard/tasks/](src/app/dashboard/tasks/),
[automations.sql](supabase/migrations/20261204000018_automations.sql)

Most of this already exists in the database and simply is not surfaced in the UI:

- **Task types** — `follow_up_tasks.kind` is already an enum: `manual`, `unanswered_enquiry`,
  `treatment_follow_up`, `recall`, `cancellation_follow_up`, `appointment_request`, `handover`,
  `new_lead`, `awaiting_patient`, `other`
  ([automations.sql:17-20](supabase/migrations/20261204000018_automations.sql#L17-L20)).
- **Attached to a patient** — `follow_up_tasks.patient_id` exists, and `lead_id`.
- **Attached to a staff member** — `assigned_to` exists, referencing `users`.

So the work is UI: a type select, a patient picker (the same combobox as note 1b — build it once,
use it in both places), and an assignee select.

Open:
- Several kinds are written by automations, not people. Should the manual create form offer all ten
  or only the ones a human would reasonably pick? Letting someone hand-pick `unanswered_enquiry`
  will corrupt the automation reporting.
- Assign to a user or to a practitioner? Different tables; `practitioners.user_id` links them, but
  not every user is a practitioner.

## 10. Link practitioners / staff to a practice location — **Open**

`practitioners` has `practice_id` but no location link
([appointments.sql:14-25](supabase/migrations/20261205000019_appointments.sql#L14-L25)), so a
multi-location practice cannot record who works where. Request is to link practitioners and staff to
locations so the team can look at data at a high level.

Open:
- One location per practitioner or many? Many is the realistic answer (a dentist covering two sites)
  and means a join table, not a column.
- Does the link carry working hours per location? If note 8's utilisation metric is wanted, yes —
  which makes this a prerequisite for note 8 and raises its priority.
- Staff (users) as well as practitioners, or practitioners only? The ask says both.
- Should the link drive the booking form, filtering the practitioner dropdown to those who work at
  the selected location? That is the immediate practical payoff.

## 11. Mandatory-field marking and error display — **Done**

Files: [shared.tsx](src/components/patients/shared.tsx), [api.ts](src/components/patients/api.ts)

Two real defects, and they are the same defect from both ends:

- **Mandatory fields are not marked.** `Field` renders a label, the control and an optional hint
  ([shared.tsx:20-28](src/components/patients/shared.tsx#L20-L28)). There is no required indicator
  and no per-field error slot. Ask: an asterisk on required fields, and the field flagged red when
  it fails on submit.
- **Errors appear only at the bottom, detached from the field.** `errorText` takes the API's zod
  issues and **throws away `path`**, joining the messages into one string
  ([api.ts:18-24](src/components/patients/api.ts#L18-L24)), which `FormError` prints at the foot of
  the form. You cannot tell which field each message refers to. The ask — show exactly which fields
  need updating and what — is right, and the information is already there; we are discarding it.

Defined enough to build now. Shape:
1. Keep `path` when parsing the error: return a map of field path to message alongside the summary.
2. Give `Field` a `required` prop (asterisk, `aria-required`) and an `error` prop (red border via
   `aria-invalid`, message under the field, wired with `aria-describedby`).
3. Keep a summary at the top of the form listing the failing fields as links that focus them — what
   screen-reader and keyboard users rely on, and what makes a long form usable.
4. Move focus to the first invalid field on submit.

Cross-cutting: `Field`, `FormError` and `errorText` are shared by the patient forms, the appointment
dialog and others, so fixing it once improves every form. Doing it **before** notes 2, 4 and 5 add
many more fields is the right order — those forms will be long, and a long form with bottom-only
errors is precisely the problem described.

---

## Suggested order

1. **Note 11** (mandatory markers and inline errors) — defined, cross-cutting, and the longer forms
   coming in notes 2/4/5 depend on it being right first.
2. **Note 1a** (appointment type dropdown) — live bug, small.
3. **Note 9** (tasks UI) — the data model is already there; this is surfacing it.
4. **Note 1b** (patient combobox) — build once, reused by tasks and elsewhere.
5. **Note 10** (practitioner to location) — unblocks utilisation in note 8, improves booking.
6. **Notes 2, 4, 5, 6** — the data-model expansion, once the decisions below are settled.
7. **Notes 7, 8, 3** — the analytics layer. Depends on everything above and on definitions we have
   not agreed yet.

## Decisions needed before much of this can start

- Which note-2 fields live on the patient and which on the appointment.
- How special-category data (religion, ethnicity, health, habits) is collected, who sees it, and
  whether it may inform marketing. Gates notes 2, 4 and 5.
- The source vocabulary: acquisition source vs record source vs touchpoint channel. Gates notes 6
  and 8.
- Whether a treatment / product catalogue with prices exists or needs building. Gates note 7 and the
  realistic version of LTV.
- Definitions for new / retained / loyal, for calendar fullness, and for practitioner performance.

---

## Build log

**Note 11 — mandatory markers and per-field errors. Done.**
New module [form-errors.tsx](src/components/patients/form-errors.tsx): keeps the `path` the API
already sends, maps it to a label and a control id per form, and gives forms `useFormErrors`.
[Field](src/components/patients/shared.tsx) gained `required` (asterisk plus `aria-required`) and
`error` (red control via `aria-invalid`, message under the field, `aria-describedby` wired). An
`ErrorSummary` sits at the top of the form naming each failing field as a button that focuses it,
and submit moves focus to the first failure. Unmapped paths fall back to the summary rather than
disappearing. Wired into the new appointment dialog and the new patient form; the shared pieces are
ready for every other form.

**Note 1a — appointment type dropdown. Done.**
`APPOINTMENT_TYPE_LABELS` added next to `APPOINTMENT_TYPES` in
[appointments.ts](src/lib/validation/appointments.ts); the dialog now renders a select over the
enum. Covered by a test asserting the labels and the enum cannot drift apart.

Tests: [tests/unit/form-errors.test.ts](tests/unit/form-errors.test.ts), 11 cases. Full suite 1478
passing, typecheck and lint clean.
