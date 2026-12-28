# Design system

_Last updated: 2026-12-11. Tokens live in `src/app/globals.css`; the audit is
`scripts/dev/design-audit.mjs`; screenshots come from `scripts/dev/screenshot.mjs`._

## Palette

Defined as Tailwind tokens (`bg-brand-*`, `text-brand-*`, `border-brand-*`) and
mirrored into the shadcn semantic variables so every component inherits it.

| Token             | Value     | Use                                              |
| ----------------- | --------- | ------------------------------------------------ |
| `brand-cream`     | `#f7f3e9` | marketing page ground                            |
| `brand-paper`     | `#faf7f0` | app background (`--background`)                  |
| `brand-surface`   | `#fffdf7` | raised cards (`--card`)                          |
| `brand-mint`      | `#dcece7` | quiet bands, accents (`--secondary`, `--accent`) |
| `brand-pine`      | `#102c2a` | primary ink (`--foreground`)                     |
| `brand-teal`      | `#0b766e` | actions and links (`--primary`)                  |
| `brand-teal-deep` | `#075e58` | pressed actions                                  |
| `brand-muted`     | `#526864` | secondary text (`--muted-foreground`)            |
| `brand-ink-soft`  | `#36514e` | body text on cream                               |
| `brand-line`      | `#e4e0d5` | hairlines and borders (`--border`)               |
| `brand-shadow`    | `#c7ddd6` | the offset card shadow                           |

Semantic colors stay conventional and are never branded: red for critical,
amber for advisory, green for success. The theme is locked to light
(`enableSystem={false}`); the `.dark` block is unused.

## Type

- Geist Sans for UI and body, Geist Mono for data labels, values and file names.
- 12px is the minimum rendered text size; tertiary labels are mono uppercase
  with wide tracking.
- Headings: `font-semibold tracking-tight`, hero at `text-5xl` to `text-7xl`
  with tight leading.

## Layout and shape

- Content column `max-w-7xl` with `px-5 lg:px-8`; sections `py-16` to `py-24`.
- Cards `rounded-2xl`, controls `rounded-md`, pills `rounded-full`.
- Hairlines are `brand-line` or `brand-pine/15`; the marketing hero card uses
  the offset `brand-shadow` instead of a soft grey shadow.

## Rules

1. A new color is a new token, not a hex literal in a component.
2. Every interactive target is at least 44px on mobile (40px is the audit's
   hard minimum) and has a visible `:focus-visible` outline.
3. Text meets WCAG AA against its effective background (4.5:1, 3:1 large).
4. Copy is information-only: no diagnosis, no reassurance, no invented claim.
5. Red is only for critical findings, never for decoration.

## Audit matrix

`node scripts/dev/design-audit.mjs <url> [--static]` checks overflow, contrast,
tap targets, type sizes, heading structure, the mobile menu, keyboard focus
visibility and shape/palette consistency.

Measured consistency on every renderable page (2026-12-11): **9 distinct text
colors, 8 background colors, 4 corner radii** (8px controls, 10px default,
16px cards, full pills), and every reachable control shows a focus outline or
ring. The palette count fell from 11 when the last off-token literals
(`#5eead4`, `#9fc8bf`, `#c7d8d4`) were normalized to `brand-mint`.

| Page                | Desktop | Mobile  | Evidence                   |
| ------------------- | ------- | ------- | -------------------------- |
| `/`                 | pass    | pass    | design-audit.mjs           |
| `/privacy`          | pass    | pass    | design-audit.mjs           |
| `/terms`            | pass    | pass    | design-audit.mjs           |
| `/contact`          | pass    | pass    | design-audit.mjs           |
| `/pricing`          | pending | pending | needs Clerk (HA-006)       |
| `/login`, `/signup` | pending | pending | needs Clerk (HA-006)       |
| `/dashboard/**`     | pending | pending | needs Clerk (HA-006)       |
| `/share/[token]`    | pending | pending | needs seeded data (HA-006) |

## Honest limits

The audit measures objective quality (contrast, target size, overflow, type
size, structure) and cannot judge taste. Screenshots are produced for a human
to review; the design claims in this repository rest on the audit and on the
written principles above, not on a claim that the pages are beautiful.
