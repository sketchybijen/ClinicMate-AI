# Theme — Modern Dental Calm

The product's colour and type live in one place: [globals.css](src/app/globals.css). A component
should never hard-code a colour; it uses a token, so both themes change together and nothing is
missed.

## Where things are defined

| What | Where |
| --- | --- |
| Token values, light | `:root` in [globals.css](src/app/globals.css) |
| Token values, dark | `.dark` in [globals.css](src/app/globals.css) |
| Token → Tailwind class | `@theme inline` block at the top of the same file |
| Fonts | [layout.tsx](src/app/layout.tsx) — Inter as `--font-sans`, Manrope as `--font-manrope` |

Dark mode is driven by a `.dark` class on an ancestor (`@custom-variant dark`), which is what
`next-themes` sets. Nothing in this change alters that mechanism.

## The palette

Light: background `#F5F7F3` · sidebar `#EAF0EA` · cards `#FFFFFF` · primary `#167C80` ·
secondary `#A8C5B5` · text `#203C40` · borders `#DCE5DE`

Dark: background `#172B2D` · sidebar `#1C3335` · cards `#20383A` · primary `#55AFA5` ·
secondary `#789F91` · text `#E6F0EC` · borders `#355052`

Values are stored as `oklch()` — the existing convention in this file — with the source hex in a
comment beside each one.

## How to use them

- **Teal (`primary`) is for primary actions**: the main button in a form or dialog, the active
  sidebar item, the focus ring. One primary action per view.
- **Sage (`secondary`) is for secondary, lower-emphasis elements.** Never use it for the action you
  want someone to take.
- **Status uses the semantic pairs**, not a hand-picked colour: `success`, `warning`,
  `destructive`, each with its own `-foreground`. Use them as a pair — `bg-warning
  text-warning-foreground` — because the foreground is the tone checked against that surface.
- **`muted` / `muted-foreground`** for supporting text, `accent` for hover and selected surfaces.

## Contrast

Every surface and foreground pair meets WCAG AA for normal text (4.5:1). Measured:

| Pair | Light | Dark |
| --- | --- | --- |
| Body text on background | 10.9 | 12.7 |
| Body text on card | 11.8 | 10.7 |
| Body text on sidebar | 10.2 | 11.5 |
| `primary-foreground` on `primary` | 5.0 | 6.1 |
| `secondary-foreground` on `secondary` | 6.4 | 5.3 |
| `muted-foreground` on background | 5.3 | 7.4 |
| `destructive-foreground` on `destructive` | 6.5 | 6.1 |
| `success-foreground` on `success` | 5.4 | 7.2 |
| `warning-foreground` on `warning` | 5.1 | 7.5 |

**The dark primary needs a dark foreground.** `#55AFA5` is light enough that white text on it is
only 2.6:1. `--primary-foreground` in the dark theme is therefore a deep teal, not white. The same
applies to `secondary` and `destructive`. If you change one half of a pair, re-check the other.

## Typography

- **Manrope** for headings. `globals.css` applies `font-heading` to `h1`–`h6` in the base layer, so
  a new component inherits it without opting in. `font-heading` also covers card and dialog titles,
  which are not heading elements.
- **Inter** for body text, as `--font-sans`.

Both are loaded through `next/font/google` with `display: "swap"`, so they are self-hosted and there
is no layout shift or third-party request at runtime.

## State conventions

- **Hover** — `accent` / `sidebar-accent` surface.
- **Focus** — a visible ring in `ring` (the primary teal). Never remove it; `:focus-visible` keeps
  it off mouse clicks.
- **Selected** — filled with `primary`. This must differ from hover: before this change the sidebar
  used the same `bg-muted` for both, so the current page was indistinguishable from the one under
  the cursor.
- Never rely on colour alone. A status that matters carries a label or an icon too, so it survives
  greyscale and colour blindness.

## Colours that are data, not theme

Practitioner diary colours (`practitioners.colour`) identify a person on the calendar, so they are
stored per practitioner rather than themed. The presets in
[practitioners-manager.tsx](src/components/calendar/practitioners-manager.tsx) were chosen to sit
with this palette while staying distinguishable, and each is dark enough for white text (≥4.7:1).

Note the database default is still `#2563eb` (migration `20261205000019_appointments.sql`), which is
outside the palette. Existing practitioners keep whatever colour they were given. Changing the
default would need a migration and is not part of this change.
