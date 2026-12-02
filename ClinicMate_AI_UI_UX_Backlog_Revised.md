# ClinicMate AI --- UI / UX Backlog and Product Decisions

**Status:** Decisions consolidated from Rounds 1--3\
**Source:** Original `UI / UX notes — backlog` plus product-owner
decisions\
**Purpose:** Working specification for Claude Code. This document
records what is agreed, what is already built, and what still needs
technical or compliance clarification.

## Status key

-   **Done** --- implemented; retain the build record.
-   **Decided** --- product behaviour agreed; implementation may still
    be required.
-   **Open implementation** --- product direction is agreed, but
    technical detail or sequencing remains.
-   **Compliance review** --- must be assessed before implementation or
    use with live patient data.

------------------------------------------------------------------------

# 1. Appointment creation and patient selection

## 1.1 Appointment type dropdown --- Done

The appointment type field was changed from free text to a select using
the existing `APPOINTMENT_TYPES` enum and human-readable labels.

Supported values:

`check_up` · `hygiene` · `consultation` · `treatment` · `emergency` ·
`follow_up` · `other`

`APPOINTMENT_TYPE_LABELS` is exported alongside the enum. Keep the
labels and enum in sync and use the labels consistently in the calendar
and appointment detail views.

## 1.2 Patient selection --- Done (see Section 16)

**Decision:** Use a searchable combobox with keyboard navigation, not a
plain select.

Requirements: - Search-backed; do not load every patient into a
dropdown. - Support keyboard navigation (arrow keys, Enter to select,
Escape to close). - Use accessible combobox/listbox semantics and
appropriate ARIA attributes. - Reuse the component in appointment
creation and task creation. - Preserve scalability for practices with
large patient lists.

The existing `@base-ui/react` dependency may provide the required
primitive.

**Implementation:** Replace the current type-ahead list of buttons with
the accessible combobox. Retain debounced search and server-side
querying.

## 1.3 Appointment notes template --- Done (see Section 16)

**Decision:** One global notes template, editable by each practice in
settings.

Requirements: - Provide a default global template for new
appointments. - Each practice can customise its own template through an
authorised settings interface. - The template is pre-filled into the
appointment notes field. - Do not overwrite text a user has already
entered. - If the template changes while the form is open, do not
silently replace the user's text. - Record which practice's template was
applied where useful for audit/debugging.

**Open implementation detail:** Define whether the template is applied
only when a new appointment form opens or also when the appointment type
changes. The agreed model is global per practice, not separate templates
per appointment type.

------------------------------------------------------------------------

# 2. Appointment information and clinical context

## 2.1 Structured appointment and patient fields --- Decided / Open implementation

The following information should be captured in a structured way rather
than relying entirely on free text.

  -----------------------------------------------------------------------
  Information                         Agreed storage / behaviour
  ----------------------------------- -----------------------------------
  Patient's common problem /          Store on both the patient profile
  presenting complaint                and the appointment

  Other diseases / medical conditions Store on the patient profile and
                                      show relevant information on
                                      appointments

  Vulnerable habits (e.g. smoking,    Store on the patient profile and
  grinding, sugar)                    show relevant information on
                                      appointments

  Upsell / treatment opportunities    Support AI suggestions and manual
  from conversations                  entry

  Booking channel (online, walk-in,   Track as a source/touchpoint;
  phone, WhatsApp, etc.)              distinguish acquisition source from
                                      record source and channel

  Free-form notes                     Retain as a free-text field at the
                                      end of the appointment form
  -----------------------------------------------------------------------

Requirements: - The patient profile is the ongoing source for medical
conditions and habits. - Appointment views should surface relevant
patient-level context to the practitioner without requiring it to be
re-entered each time. - Presenting complaint is recorded on both patient
and appointment. Define whether the patient-level field represents the
latest/current complaint or a longitudinal history; do not silently
overwrite historical appointment complaints. - AI-extracted treatment
opportunities must be suggestions only. A staff member must
review/confirm them before they are treated as fact or shown as
confirmed clinical information. - Staff must be able to add treatment
opportunities manually. - Keep required fields to the minimum needed to
create a booking. Other structured fields should be optional or
completed progressively. - Patient-created online booking requests
collect basic details only; staff triage and enrich the record later. -
Structured fields must have clear labels and render meaningfully in the
practitioner appointment view (e.g. labelled chips or flags); do not
rely on colour alone.

**Open implementation details:** - Define the precise field types and
controlled vocabularies for habits and conditions. - Define which
appointment fields are required for each booking route. - Define the
patient-level presenting-complaint update/history behaviour. - Define
the review and confirmation workflow for AI suggestions. - Decide
whether patient-level medical details need an appointment-time snapshot,
or whether the appointment view should always show the current patient
profile. Avoid contradictory historical records.

**Compliance review:** - Medical conditions and habits are health
information and special-category personal data. Confirm the lawful basis
and Article 9 condition, access controls, retention, audit, export and
deletion behaviour before using live data. - Restrict clinical details
to roles with a genuine need to know. Do not assume all reception or
administrative users should see them. - Update `DATA_PROTECTION.md`,
retention policies and data export/deletion paths as part of
implementation. - Use synthetic data in development and demos.

------------------------------------------------------------------------

# 3. Patient creation and demographics

## 3.1 Patient creation form --- Decided / Open implementation

The current patient creation schema includes first name, last name,
preferred name, date of birth, mobile, phone, email and status.

**Decision:** Support core demographics. Do not expand the initial
patient creation flow into a long form.

Requirements: - Keep patient creation quick enough for reception staff
creating a record during a phone call. - Collect only essential
information at initial creation. - Support progressive completion of the
patient profile after creation. - Share relevant patient/appointment
field components where this avoids duplicate entry. - Do not make
sensitive equality-monitoring fields mandatory parts of routine patient
creation.

## 3.2 Demographic data and equality monitoring --- Decided / Compliance review

**Decisions:** - Support core demographics. - Sensitive demographic
information, if collected, is staff-entered. - Individual sensitive
demographic information is visible to practice managers and owners. -
Marketing use is practice-configurable.

The original request mentioned demographic monitoring, including
religion. The agreed Round 2 choice is **core demographics**, not a
broad equality-monitoring dataset. Do not add religion, ethnicity,
sexual orientation, disability or other sensitive equality fields by
assumption. Any proposed expansion requires a separate product-owner
decision and compliance review.

Requirements and safeguards: - Do not infer sensitive demographic
attributes. - If a future approved field is collected, record it as
supplied by the patient or explicitly confirmed by them; staff entry
must accurately reflect the patient's response rather than staff
inference. - Provide a clear purpose and privacy information at
collection. - Apply role-based access; the agreed intended visibility
for sensitive demographic fields is practice managers and owners. - Keep
access auditable. - Do not use sensitive demographic or health data for
marketing by default.

**Important unresolved compliance question:** "Practice-configurable"
does not itself establish a lawful basis for marketing use. Before
enabling any marketing segmentation using sensitive or special-category
data, assess UK GDPR Article 6 and Article 9 requirements, PECR where
relevant, transparency, necessity, fairness and whether the proposed use
is permitted at all. Implement a technical default that excludes
sensitive demographic and clinical data from marketing segmentation
unless a separately approved, legally reviewed use case exists. A
practice setting must not override legal restrictions.

------------------------------------------------------------------------

# 4. Patient sources and touchpoint history

## 4.1 Distinguish three concepts --- Decided

Track three separate concepts:

1.  **Acquisition source** --- where the patient originally came from
    commercially (e.g. referral, website, walk-in, advertising).
2.  **Record source** --- how the patient record was created in
    ClinicMate (e.g. manual entry, CSV import, PMS sync, WhatsApp).
3.  **Touchpoint channel** --- each interaction channel along the
    journey (e.g. phone, WhatsApp, website, email, in person).

Do not conflate these fields. The existing `patients.source` describes
record creation, while `leads.source` is closer to commercial
acquisition. Review and migrate naming carefully rather than changing
semantics silently.

## 4.2 Lead-to-patient history --- Decided

**Decision:** Preserve the original lead history and show a unified
patient timeline.

Requirements: - Retain the lead record and its activities after
conversion. - Link the lead to the resulting patient record. - Show a
unified timeline of lead and patient touchpoints. - Preserve the
original event/channel/time information. - Avoid duplicate events when
data is synchronised or imported. - Support multiple touchpoints per
patient.

## 4.3 Attribution --- Open implementation

The three source concepts are agreed, but the attribution model still
needs a product/analytics definition: - Preserve first-touch and
last-touch values. - Retain the full touchpoint history so multi-touch
attribution can be calculated later. - Do not claim a causal marketing
attribution model until the calculation rules are defined. - Define how
multiple leads, referrals or repeat enquiries are associated with one
patient.

------------------------------------------------------------------------

# 5. Treatment catalogue and patient lifetime value

## 5.1 Practice treatment/product catalogue --- Already built (see Section 16)

**Decision:** Build a basic catalogue first.

Initial requirements: - Practice-managed list of
treatment/service/product names. - Support prices where the practice
chooses to provide them. - Support location-specific differences or
overrides where needed. - Allow catalogue items to be referenced by
treatment proposals and appointment records. - Avoid building a full
inventory or ecommerce system in this phase.

Future extension may add richer descriptions, categories, durations,
availability, clinician eligibility and other attributes, but these are
not required for the basic first version.

## 5.2 Treatment opportunities and status --- Open implementation

Support treatment/product proposals associated with a patient. At
minimum, plan for statuses such as: - Proposed - Accepted - Declined -
Completed

A proposal should reference a catalogue item where possible and retain
the price/value presented at the time of proposal. AI may suggest a
proposal from a conversation, but staff review is required before saving
it as a confirmed opportunity.

## 5.3 Patient lifetime value --- Decided / Open implementation

**Decision:** Calculate patient value from appointments rather than
relying on a manually typed lifetime-value figure.

Requirements: - Use completed appointments and the associated
treatment/service values as the initial calculation basis. - Keep
proposed/accepted/declined treatment value separate from realised
value. - Do not count an unaccepted proposal as revenue. - Make the
calculation definition visible to users. - Do not present
appointment-derived value as verified cash received; payments are not
currently implemented. - Where price data is missing, show the figure as
incomplete/unavailable rather than inventing a value.

**Open implementation details:** - Define how completed appointment
value is assigned (catalogue price, practitioner-entered actual value,
or another agreed field). - Define treatment of discounts, refunds,
split appointments and multiple treatments in one appointment. - Define
whether LTV is lifetime-to-date or a selected reporting period. - Decide
which roles can see patient commercial value. The original notes
identify this as commercially sensitive and potentially inappropriate in
the clinical chair; apply least privilege.

------------------------------------------------------------------------

# 6. Patient relationship stages and calendar analytics

## 6.1 Relationship stages --- Decided / Open implementation

**Decision:** Relationship-stage thresholds must be configurable by each
practice.

The intended stages are: - New - Retained - Loyal

Requirements: - Derive stages from appointment/patient history rather
than relying on staff to hand-set labels. - Allow authorised practice
users to configure the thresholds and definitions. - Display the active
definition so users understand what each stage means. - Recalculate
consistently when relevant appointment history changes. - Define
handling of cancelled, failed-to-attend and incomplete appointments.

**Open implementation detail:** Define the configurable rule builder or
limited settings model (e.g. first completed appointment, return within
a configurable period, minimum completed-appointment count and/or
relationship duration). Avoid an unnecessarily complex rules engine for
the first release.

## 6.2 Calendar display --- Decided

**Decision:** Let users switch between: - Practitioner-based appointment
colours. - Patient relationship-stage appointment colours.

The calendar already uses practitioner colours. Do not force two
competing colour encodings onto the same appointment block. Provide a
clear user-selectable display mode. Always include a text label or other
non-colour cue so the meaning is accessible in greyscale and to
colour-blind users.

## 6.3 Calendar analytics and utilisation --- Partly decided

The product request includes: - New patients per week. - New patients by
acquisition source. - Calendar fullness / practitioner utilisation.

**Decision:** Defer diary utilisation for now. Do not implement or
display a utilisation metric in the initial scope.

New-patient reporting depends on the source vocabulary in Section 4 and
the relationship-stage rules above.

The original proposed practitioner metrics later include diary
utilisation (see Section 8). This creates a scope conflict that must be
resolved before implementation: Round 3 explicitly deferred utilisation,
so treat it as **deferred**, not as an initial metric, until the product
owner changes that decision.

------------------------------------------------------------------------

# 7. Tasks and staff assignment

## 7.1 Task type dropdown --- Done (see Section 16)

The database already defines task kinds:

`manual`, `unanswered_enquiry`, `treatment_follow_up`, `recall`,
`cancellation_follow_up`, `appointment_request`, `handover`, `new_lead`,
`awaiting_patient`, `other`

**Decision:** Allow staff to select all existing task types in the
manual task creation form.

Requirements: - Render a human-readable dropdown rather than raw enum
values. - Keep labels aligned with the database enum. - Preserve the
distinction between manually created and automation-created tasks in
reporting/audit, even though all task kinds are available to staff. -
Validate that users have permission to create and assign the selected
task.

## 7.2 Patient and assignee selectors --- Done (see Section 16)

-   Link tasks to a patient using the shared searchable patient
    combobox.
-   Support assignment to both staff users and practitioners.
-   Provide separate selectors for staff users and practitioners so the
    two identity types are not confused.
-   Preserve the existing `assigned_to` relationship where appropriate,
    and inspect the current schema before introducing a practitioner
    assignment model.
-   Ensure assignment is restricted to eligible users/practitioners in
    the relevant organisation/practice/location.

------------------------------------------------------------------------

# 8. Practitioner dashboard, performance and feedback

## 8.1 Practitioner dashboard --- Decided

Create a practitioner-focused dashboard scoped to the signed-in
practitioner.

Initial panels: 1. **My schedule** --- today's and this week's
appointments for the practitioner. 2. **My open items** --- actions
requiring attention, such as tasks, reviews and outstanding work
assigned to them. 3. **My performance** --- agreed initial performance
metrics, subject to the utilisation conflict below.

Do not include a patient-feedback dashboard panel as a mandatory initial
practitioner dashboard panel unless it is separately approved; feedback
capture and visibility are specified in Section 8.4.

The dashboard should live under the existing dashboard route structure.

## 8.2 Row-level access and management visibility --- Decided / Open implementation

**Decision:** Owners and practice managers have configurable permissions
for dashboard panels and practitioner information.

Requirements: - Practitioner users see their own schedule, open items
and permitted own-performance information. - Enforce practitioner
row-level restrictions in the database, not merely by hiding UI
panels. - Owners and practice managers can be granted access per
panel/metric according to configured permissions. - Schedule access,
performance access and feedback access must be independently
configurable. - Keep the permission matrix and database RLS policies
aligned. - Add tests that prove a practitioner cannot read another
practitioner's restricted rows through direct API/database access.

**Open implementation detail:** Define default permission presets for
owner, practice manager, dentist, receptionist and admin staff. The
product decision is configurable access; exact defaults and permission
names still need to be specified.

## 8.3 Practitioner performance metrics --- Decided with one conflict

Round 3 selected: - Appointments completed. - No-show rate. - Diary
utilisation.

However, Round 3 also explicitly selected **defer utilisation** in the
diary-utilisation question.

**Implementation interpretation:** Include appointments completed and
no-show rate in the initial practitioner performance dashboard. Defer
diary utilisation until working-hours data, calculation rules and the
product-owner decision are settled. Do not silently implement
utilisation based on the later multi-select answer; raise this conflict
for confirmation if the owner wants it included immediately.

Metric definitions still required: - Define the reporting window (today,
week, month, custom period). - Define which appointment statuses count
as completed. - Define no-show numerator and denominator, including
treatment of cancellations and reschedules. - Ensure metrics are
comparable across practitioners and locations. - Do not display
treatment value as practitioner performance without a separately agreed
definition and permissions.

## 8.4 Patient feedback --- Decided / Open implementation

**Decisions:** - Support both automated post-appointment feedback
requests and staff-recorded feedback. - Practitioners can see both
individual feedback and aggregated results, subject to permissions.

Requirements: - Add feedback capture as a feature; it does not exist in
the current product. - Support feedback requests through approved
channels (e.g. WhatsApp/email), with delivery status and appropriate
communication preferences/consent checks. - Support staff recording
feedback received through other routes. - Associate feedback with the
relevant practice and, where appropriate, appointment/practitioner. -
Provide permission-controlled views for individual comments and
aggregate scores/trends. - Make the feedback source clear (automated
request or staff-recorded). - Avoid implying that feedback is
representative of all patients. - Define retention and handling of
potentially sensitive comments.

**Open implementation/compliance details:** - Decide whether feedback is
attributable, anonymous or supports both modes. - Define question set,
rating scale and free-text options. - Define whether patients can
request removal or correction of feedback. - Review privacy information,
communication permissions, retention and access to comments. - Consider
employment/fairness implications before using feedback as a
staff-performance or disciplinary measure.

------------------------------------------------------------------------

# 9. Practitioner and staff location assignments

## 9.1 Many-to-many location links --- Partly done (see Section 16)

**Decision:** Both practitioners and staff can be associated with
multiple practice locations, with location-specific working hours.

Requirements: - Use many-to-many relationships rather than a single
location column on a practitioner or staff record. - Support a person
working at more than one location. - Store working hours per person and
location. - Support effective dates or an equivalent approach if working
patterns change over time. - Use the location relationship in
scheduling, filtering and reporting. - Enforce organisation/practice
tenancy and location permissions.

## 9.2 Booking practitioner list --- Done (see Section 16)

**Decision:** Show all practitioners with their locations; do not
automatically filter the practitioner list to the selected location.

Requirements: - Clearly display the location(s) at which each
practitioner works. - Do not imply that a practitioner is available at a
location simply because they are associated with it. - Validate actual
location assignment and availability before confirming an appointment. -
Keep appointment confirmation rules aligned with the authoritative
diary/source of truth.

------------------------------------------------------------------------

# 10. Forms, validation and accessibility

## 10.1 Mandatory-field markers and per-field errors --- Done

The shared form components now: - Mark required fields with an asterisk
and `aria-required`. - Display per-field errors with `aria-invalid`,
inline messages and `aria-describedby`. - Preserve Zod issue paths and
map them to field labels/control IDs. - Show an error summary at the top
of the form with buttons that focus the invalid fields. - Move focus to
the first invalid field on submit. - Retain unmapped errors in the
summary rather than dropping them.

The work is in `src/components/patients/form-errors.tsx` and shared form
components. It was wired into the new appointment dialog and new patient
form.

## 10.2 General form requirements --- Decided / implementation standard

-   Keep initial booking and patient creation short.
-   Mark required and optional fields clearly.
-   Display errors beside the relevant fields and in an accessible
    summary.
-   Use accessible keyboard navigation for comboboxes and other
    controls.
-   Do not rely on colour alone to convey status.
-   Avoid losing user-entered text when defaults/templates change.

------------------------------------------------------------------------

# 11. Security, privacy and data governance requirements

These requirements apply across the backlog and are not optional UI
polish.

1.  **Data minimisation:** collect only information needed for the
    stated practice purpose.
2.  **Special-category data:** identify health and any sensitive
    demographic fields; document the lawful basis and applicable Article
    9 condition before processing.
3.  **Role-based access:** restrict clinical and sensitive information
    to authorised roles and enforce access server-side and through RLS.
4.  **Purpose limitation:** do not repurpose clinical or sensitive
    demographic data for marketing merely because it exists in the CRM.
5.  **Marketing controls:** keep marketing preferences, lawful
    basis/consent records and suppression status separate from clinical
    records. Practice configuration cannot override legal requirements.
6.  **Audit:** log access or changes to sensitive information where
    appropriate, without copying clinical content into ordinary logs.
7.  **Retention:** define retention and deletion behaviour for patient
    data, clinical context, feedback, touchpoints and documents.
8.  **Patient rights:** ensure export, correction and deletion workflows
    account for the new fields and linked records.
9.  **DPIA and contracts:** assess the need for a DPIA and ensure
    controller/processor roles, agreements and supplier controls are
    documented.
10. **Development data:** use synthetic patient data in development,
    tests and demos.
11. **AI governance:** AI-extracted treatment opportunities remain
    suggestions until reviewed by an authorised staff member. AI must
    not diagnose or provide treatment recommendations.
12. **Security tests:** add tenant-isolation, role-permission and
    row-level access tests for all new fields and panels.

------------------------------------------------------------------------

# 12. Decisions requiring confirmation or further specification

The following are not reasons to block all UI work, but must be resolved
before the relevant feature is implemented or exposed to live data.

## Product / implementation questions

1.  **Global notes template behaviour:** when exactly is the practice
    template applied, and how is it protected from overwriting
    user-entered text?
2.  **Presenting complaint history:** how should the patient-level
    complaint coexist with historical appointment-specific complaints?
3.  **Clinical field vocabulary:** what structured values are required
    for medical conditions and habits, and can practices add custom
    values?
4.  **AI treatment suggestions:** what review action/status is required
    before a suggestion becomes a saved treatment opportunity?
5.  **Patient stages:** what configurable settings are exposed (return
    period, completed appointment count, relationship duration), and
    which appointment statuses count?
6.  **Treatment value:** which field is the source for completed
    appointment value, and how are discounts, refunds and multiple
    treatments handled?
7.  **LTV reporting:** define lifetime-to-date versus period-based value
    and who can see it.
8.  **Attribution:** define first-touch and last-touch rules, while
    preserving the full touchpoint history.
9.  **Task assignment:** determine the schema/API approach for separate
    staff-user and practitioner assignments.
10. **Dashboard permissions:** define default role presets and the
    individual permissions for schedule, tasks, performance and
    feedback.
11. **Performance definitions:** define reporting periods, completed
    appointment status and no-show denominator.
12. **Utilisation conflict:** Round 3 deferred diary utilisation in one
    answer but selected it in the performance-metrics multi-select.
    Current implementation interpretation is to defer it until
    explicitly reconfirmed.
13. **Feedback design:** define question set, rating scale,
    anonymity/attribution and feedback-removal workflow.
14. **Location working hours:** define weekly schedules, breaks,
    exceptions, holidays and effective dates.
15. **Practitioner display:** show all practitioners with their
    locations, but define how the UI communicates location eligibility
    versus actual availability.

## Compliance / governance questions

1.  Confirm lawful basis and Article 9 condition for each category of
    health or sensitive demographic data.
2.  Confirm whether any equality-monitoring fields beyond core
    demographics are genuinely required; none should be added without a
    separate decision.
3.  Review the selected staff-entered sensitive-demographic collection
    approach, including how staff record patient-provided answers and
    how patients are informed.
4.  Assess the requested practice-configurable marketing use of
    demographic/sensitive data. Do not enable sensitive-data marketing
    segmentation unless a specific use is legally reviewed and approved.
    Default to exclusion.
5.  Define access boundaries for clinical conditions and habits,
    including whether reception staff can see any subset.
6.  Confirm retention, audit, export, correction and deletion
    requirements for all new data.
7.  Assess automated feedback requests under UK GDPR and PECR, including
    channel-specific preferences and suppression.
8.  Review feedback use in practitioner performance management,
    including fairness, representativeness and access controls.
9.  Update `DATA_PROTECTION.md`, privacy notices, DPIA and relevant
    processor/supplier documentation before live deployment.

------------------------------------------------------------------------

# 13. Suggested implementation order

Preserve the already completed work and sequence remaining development
to minimise rework.

1.  **Keep completed foundations:** form error handling and appointment
    type dropdown.
2.  **Shared UI components:** searchable patient combobox; task type,
    patient and assignee selectors.
3.  **Appointment notes template:** practice-editable global template
    with safe prefill behaviour.
4.  **Location model:** many-to-many staff/practitioner location links
    and location-specific working hours.
5.  **Patient/appointment data model:** presenting complaint, clinical
    context, habits and reviewed treatment suggestions, after
    field/access decisions are confirmed.
6.  **Patient creation and profile:** core demographics and progressive
    profile completion.
7.  **Source/touchpoint model:** acquisition source, record source,
    channel, lead-to-patient link and unified timeline.
8.  **Treatment catalogue and value model:** basic catalogue, proposal
    statuses and appointment-derived value.
9.  **Tasks:** expose existing task types and support separate
    staff/practitioner assignment.
10. **Relationship stages and calendar:** configurable thresholds and
    user-selectable calendar display.
11. **Practitioner dashboard:** schedule, open items, completed
    appointments and no-show rate; enforce row-level access.
12. **Feedback:** automated requests and staff-recorded feedback, with
    permission-controlled individual and aggregate views.
13. **Deferred analytics:** diary utilisation only after the explicit
    deferral is resolved and working-hours data/calculation rules are
    ready.

Do not build sensitive demographic collection or marketing segmentation
until the compliance questions in Section 12 have been addressed.

------------------------------------------------------------------------

# 14. Existing build log --- preserve

## Note 11 --- Mandatory markers and per-field errors --- Done

New module `src/components/patients/form-errors.tsx` keeps the `path`
the API already sends, maps it to a label and a control ID per form, and
gives forms `useFormErrors`.

`Field` in `src/components/patients/shared.tsx` gained: - `required`
(asterisk plus `aria-required`) - `error` (red control via
`aria-invalid`, message under the field, `aria-describedby` wired)

An `ErrorSummary` sits at the top of the form naming each failing field
as a button that focuses it, and submit moves focus to the first
failure. Unmapped paths fall back to the summary rather than
disappearing. Wired into the new appointment dialog and new patient
form; shared pieces are ready for other forms.

## Note 1a --- Appointment type dropdown --- Done

`APPOINTMENT_TYPE_LABELS` was added next to `APPOINTMENT_TYPES` in
`src/lib/validation/appointments.ts`; the dialog now renders a select
over the enum. A test asserts the labels and enum cannot drift apart.

Tests recorded in the original notes: -
`tests/unit/form-errors.test.ts`: 11 cases. - Full suite: 1,478 passing
at the time of the original build note. - Typecheck and lint were clean
at that time.

**Do not assume these historical test counts describe the current
repository state. Re-run tests after subsequent changes.**

------------------------------------------------------------------------

# 15. Instructions to Claude Code

Before implementing: 1. Inspect the current repository and compare it
with this backlog. 2. Identify which decided items are already
implemented, partly implemented or not started. 3. Preserve completed
work and existing architecture; do not rebuild working components
unnecessarily. 4. Identify schema changes, RLS policies, API validation,
UI, tests and documentation affected by each item. 5. Report any
contradictions or missing technical prerequisites before making
irreversible schema changes. 6. Treat the diary-utilisation decision as
deferred pending clarification. 7. Do not implement sensitive
demographic marketing segmentation by default. 8. Do not expose clinical
or sensitive data to roles without explicit permission. 9. Use synthetic
data in tests and demos. 10. Implement in small, tested increments.
Update this Markdown file as decisions are implemented, preserving the
decision history and build log.

------------------------------------------------------------------------

# 16. Build log --- implementation against this backlog

## 1.2 Patient selection combobox --- Done

`src/components/patients/patient-combobox.tsx`. Built on Base UI's
`Combobox` (already a dependency), so it carries real
combobox/listbox roles, active-descendant wiring and keyboard
behaviour (arrows, Enter, Escape, Home/End) that the previous list of
buttons did not have.

-   Search-backed, `filter={null}` because the server has already
    filtered; re-filtering in the browser would hide results the API
    deliberately returned.
-   Debounced at 250ms; a request counter discards a slow response that
    would otherwise overwrite a newer one.
-   The selected patient is kept in the item list so the selection
    survives while fresh results load.
-   Reports search failure to the user instead of rendering an empty
    list, which previously looked like "no patients found".
-   Wired into the new appointment dialog, with `invalid` and
    `describedBy` so it participates in the per-field error handling
    from Section 10.1. Ready for reuse in task creation (Section 7.2).

`NewAppointmentPrefill.patient` now carries `displayName` rather than
`name`, matching the shared `PatientOption` type; `calendar-view.tsx`
updated accordingly.

## 1.1 Appointment type labels applied consistently --- Done

`APPOINTMENT_TYPE_LABELS` is now used in the calendar grid, the day
list, the appointment detail dialog and the patient appointments card,
rather than printing raw enum values.

**Defect found and fixed while doing this:** `calendar-view.tsx` passed
a booking request's free-text `service` straight into the appointment
type prefill. With the field now a select over the enum, free text
could never match an option. It is guarded by an `isAppointmentType`
check so it only prefills on an exact match.

## Theme --- Modern Dental Calm --- Done

Documented in `THEME.md`.

-   Palette implemented as centralised tokens in
    `src/app/globals.css` (`:root` and `.dark`), in the existing
    `oklch()` convention with source hex in comments. No new
    dependency, no component rewrites.
-   Every surface/foreground pair meets WCAG AA; ratios recorded in
    `THEME.md`.
-   Inter for body text and Manrope for headings via `next/font/google`.
    `font-heading` is applied to `h1`--`h6` in the base layer, so new
    components inherit it without opting in.
-   Sidebar switched to the `sidebar-*` tokens so the specified sidebar
    colour is actually used; it previously rendered as a card.
-   Remaining hard-coded colours removed: the internal-note bubble now
    uses the `warning` pair; practitioner diary swatches retuned to sit
    with the palette (still data, not theme).

**Contrast note:** the dark primary `#55AFA5` is light enough that white
text on it is 2.6:1. `--primary-foreground` in the dark theme is a deep
teal instead. The same applies to dark `secondary` and `destructive`.

## Contradictions and prerequisites found

1.  **Diary utilisation** --- treated as deferred, per Section 8.3.
    Not implemented.
2.  **Dark theme is currently unreachable.** `next-themes` is a
    dependency but is only consumed by the toast component; no
    `ThemeProvider` is mounted and nothing sets the `.dark` class. The
    dark tokens are correct and complete, but until a provider and a
    toggle are added the product only ever renders the light theme.
    Adding them was outside this request --- flagging rather than
    assuming.
3.  **Practitioner colour default.** The database default remains
    `#2563eb`, outside the palette (migration
    `20261205000019_appointments.sql`). Existing practitioners keep
    their assigned colour. Changing the default needs a migration.

Verification after the above: typecheck clean, `eslint src` clean, full
suite 1,478 tests passing.

## Theme switching --- Done

`next-themes` was a dependency but no provider was mounted, so the
`.dark` class was never set and the dark palette was unreachable.

-   `src/components/ui/theme-provider.tsx` mounts the provider with
    `attribute="class"`, matching the `dark` custom variant in
    `globals.css`. Default is `system`.
-   `src/components/ui/theme-toggle.tsx` offers light / system / dark as
    three buttons rather than one cycling button, so the current choice
    is visible and "system" is reachable directly. It sits in the
    sidebar footer.
-   `suppressHydrationWarning` on `<html>`, since next-themes sets the
    class before React hydrates.
-   The choice is stored per browser. Carrying it between a user's
    devices would need a server-side user preference, which is a product
    decision rather than a styling one --- not done.

## 1.3 Appointment notes template --- Done

One global template per practice, as decided. Not per appointment type.

-   Migration `20261209000023_appointment_notes_template.sql` adds
    `practice_settings.appointment_notes_template` with the column
    grant, since grants on that table are an explicit allow-list.
-   `null` means "never customised" and the application falls back to
    the built-in default in `src/lib/appointments/notes-template.ts`.
    An empty string is a deliberate "no template" and is kept distinct
    from `null`, so a practice can turn the prefill off and can also
    reset to the default.
-   Editing needs `practice.manage`, inherited from the existing
    `practice_settings_update` policy; row-level policies cannot vary by
    column. That is the organisation owner and the practice manager.
    Every member can read it, because the booking form prefills it.
-   Settings card at `/dashboard/settings`, shown only to someone who
    may edit it.

**Open implementation detail from Section 1.3, now settled:** the
template is applied **when the form opens, and only then**. It is not
re-applied when the appointment type changes --- the agreed model is one
global template, so a type change has no new template to apply.

**How the "do not overwrite" promise is kept:** the template is read
server-side in the calendar page and passed down, so it is present at
first render of the form. It is the notes field's initial value and
nothing writes to that field afterwards. The template therefore cannot
arrive mid-form and replace typed text, and a template edited in
settings while a booking form is open cannot reach that open form.

An untouched template is saved as `null` rather than as the note itself,
so the diary does not fill up with empty prompts.

Tests: `tests/unit/notes-template.test.ts` (15) and
`tests/db/notes-template.test.ts` (9, covering who may write it, tenant
isolation and the column constraint).

Verification after the above: typecheck clean, `eslint src tests` clean,
full suite 1,502 passing, production build clean.

## 9.1 / 9.2 Practitioner and staff location links --- Partly done

**Finding: half of 9.1 already exists.** `practice_member_locations`
(migration 20261130000010) is already a many-to-many link between a
practice member and the locations they work at, with RLS. The staff half
of this requirement needs nothing built. Only practitioners lacked a
location link.

Done:

-   Migration `20261210000024_practitioner_locations.sql` adds
    `practitioner_locations`, deliberately shaped like the staff table:
    many-to-many, tenant-scoped composite foreign keys, RLS, explicit
    column grants, no update grant (a link is added or removed, never
    edited).
-   Linking needs `practice.manage`, matching
    `practitioners_insert/update`. Reading needs `appointments.view`,
    matching `practitioners_select`, because the booking form shows each
    practitioner's locations.
-   `locationIds` on the practitioner create/update schemas and the
    `/api/practitioners` routes. PATCH replaces the whole set rather
    than applying a delta.
-   Location checkboxes in the practitioners settings screen, and each
    practitioner's locations shown in the list.
-   **9.2 as decided:** the booking form lists *every* practitioner with
    where they work, and does not filter by the selected location. The
    field says so: working at a location is not the same as being free
    there.

Tests: `tests/db/practitioner-locations.test.ts` (13, covering
permissions, tenant isolation, duplicate links and cascade cleanup). The
shared route-test fake gained `delete`, which it did not support.

**Deliberately not done: working hours per person and location, and
effective dates.** Section 9.1 asks for them, but 12.14 leaves their
shape open (weekly schedules, breaks, exceptions, holidays, effective
dates) and 6.3 defers the diary utilisation metric that was to consume
them. Guessing a shape means migrating real rows later. The link table
lands first; the hours follow once their shape is agreed. See the
question raised with the product owner.

## Working hours --- Done (weekly pattern only)

Shape confirmed with the product owner: **a repeating weekly pattern
only**, resolving the open detail in 12.14 for this release.

-   Migration `20261211000025_practitioner_working_hours.sql`: day,
    start, end, per practitioner per location.
-   The foreign key is onto `practitioner_locations`, so hours cannot
    exist for a location the practitioner does not work at, and removing
    a location link removes its hours.
-   `time`, not `timestamptz`: "Mondays from 9" does not move when the
    clocks change.
-   Two shifts in a day are allowed (a morning and an evening list); the
    same shift twice is refused, because re-saving is a mistake rather
    than a second shift.
-   `PUT /api/practitioners/[id]/working-hours` replaces the whole
    pattern; an empty list clears it. Managed by `practice.manage`, read
    by `appointments.view`.
-   Editor in the practitioners settings screen, offering only locations
    already saved for that practitioner.

**Not built, and additive when their shape is agreed:** breaks (a child
table), dated exceptions (a separate overrides table) and effective
dates (`valid_from` / `valid_to` columns). None of them rewrite the rows
this table stores.

**These hours do not yet constrain booking.** Nothing checks an
appointment against them, and the screen says so. Enforcing them is a
separate decision: a hard block and a soft warning behave very
differently for a practice that squeezes in an emergency.

Tests: `tests/db/practitioner-working-hours.test.ts` (13) and six
validation cases in `tests/unit/form-errors.test.ts`.

Verification: typecheck clean, `eslint src tests` clean, full suite
1,535 passing, production build clean.

## 7.1 / 7.2 Tasks --- Done

-   **All ten kinds** are offered in the manual task form, with
    human-readable labels (`TASK_KIND_LABELS` beside `TASK_KINDS`). The
    validation schema previously allowed only four of them.
-   **Patient link** uses the shared searchable combobox from 1.2.
-   **Separate selectors** for a team member (`assigned_to`, a user who
    signs in) and a practitioner (`assigned_practitioner_id`, a diary
    owner who need not have a login). Two columns, not one polymorphic
    column, so each keeps its own foreign key and neither can hold the
    other's id. This settles 12.9. A task may carry both.
-   Only **active** practitioners can be assigned: a trigger refuses a
    retired diary, because work assigned there is invisible to everyone.
-   Removing a practitioner **clears the assignment and keeps the
    task**.

**Consequence of 7.1 that needed handling:** once staff can pick kinds
the automation engine uses, `kind` stops being a usable proxy for who
created a task --- and 7.1 requires that distinction be preserved for
reporting and audit. `follow_up_tasks.origin` now records it
explicitly. It is **derived by a trigger from `dedupe_key`** (which only
the engine sets, and which browser sessions cannot write), so the
engine's own inserts needed no change, and it is not granted to
`authenticated`: a staff member cannot file their own task as an
automation's, before or after the fact. Existing rows were backfilled.
Tasks the engine created now show an "Automatic" badge.

**A bug the tests caught:** the composite foreign key was first written
`on delete set null`, which nulls *every* column of the key, including
`practice_id` --- a NOT NULL column. Deleting a practitioner would have
failed outright. It is now
`on delete set null (assigned_practitioner_id)`.

Migration `20261212000026_tasks_origin_and_practitioner.sql`. Tests:
`tests/db/tasks-origin-assignment.test.ts` (13) and four unit cases. Two
existing assertions in `tests/api/tasks-leads-reviews.test.ts` were
updated: they asserted that `kind: "handover"` is rejected, which 7.1
deliberately changes.

## 5.1 Treatment catalogue --- Already built

**This is not new work: the catalogue already exists**, and 5.1
describes it.

`public.services` is a practice-managed list of treatments with name,
category, description, `price_cents`, `price_is_from`,
`duration_minutes`, `is_active` and `sort_order`, edited through the
Knowledge Centre with its draft/publish lifecycle. Prices are optional
and support "from £X".

**Location-specific prices and details already work too**, through the
Knowledge Centre's scope and override mechanism: `services.location_id`
scopes an entry to one site and `services.overrides_service_id` replaces
a broader entry there, with effective dates. The editor offers both
("Where is it offered?" and "This replaces"), the knowledge build
resolves them, and the assistant quotes the resolved price.

A separate `service_location_prices` table was written for this item and
then deleted before it shipped: it would have been a second source of
truth for price, and the assistant would have carried on quoting the
first one.

**The one thing genuinely missing** was the last line of 5.1: "allow
catalogue items to be referenced by treatment proposals and appointment
records". Every child table here points at its parent with a
tenant-scoped composite foreign key, which needs a unique
`(practice_id, id)` on the parent, and `services` never had one.
Migration `20261213000027_services_referenceable.sql` adds it. Nothing
references it yet; it is the prerequisite that lets 5.2 be written
safely when its design is agreed.

## Migrations pending on the live database

These are written and proven against the real migrations in tests, but
**not yet applied to the running database**. `npx supabase db push`:

1. `20261209000023_appointment_notes_template.sql`
2. `20261210000024_practitioner_locations.sql`
3. `20261211000025_practitioner_working_hours.sql`
4. `20261212000026_tasks_origin_and_practitioner.sql`
5. `20261213000027_services_referenceable.sql`

Until they are applied, `/dashboard/calendar`, `/dashboard/settings` and
`/dashboard/tasks` return 500: the code selects columns the database
does not have yet.

Verification: typecheck clean, `eslint src tests` clean, full suite
1,552 passing, production build clean.
