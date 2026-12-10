# UI kit (Console design system)

The UI is built with Tailwind CSS v4 and the components in [`src/ui`](../src/ui) (import from `@/ui`): keyboard-first,
dense, Geist type, an amber accent, light and dark themes.

## Gallery

`/ui` renders every component; `/ui?view=both` puts light and dark side by side. It runs on local dev and Vercel
Previews and answers `404` in production.

## Setup

- **Scope.** Wrap a screen's root in `className='console'`. That applies the Console base styles (font, colors,
  resets, focus ring) inside it only. Tailwind's preflight isn't loaded.
- **Legacy rules.** `src/app/globals.css` keeps a few unlayered page-wide rules from the old UI kit (e.g.
  `input { all: unset }`), so some layout utilities on inputs need Tailwind's `!` suffix. The comments in
  `src/ui/field.tsx` and `src/ui/choice.tsx` say where.
- **Theme.** Follows the OS until toggled; the choice is stored in `localStorage` (`ada-drop:theme`) and applied
  before paint. Use `<ThemeToggle />` or `useTheme()` (`theme`, `setTheme`, `toggleTheme`, `resetTheme`). Prefer
  tokens over `dark:`; a `.light` / `.dark` class on any element forces a theme for that subtree.
- **Motion.** Decorative effects (`NeonTail`) belong on the home screen and drawers, never in the New Airdrop modal.

## Tokens

Defined in [`src/app/globals.css`](../src/app/globals.css) as Tailwind colors:

| Token | Use |
|---|---|
| `bg`, `surface`, `surface-2` | Page, cards, raised cards |
| `line` | Borders |
| `fg`, `muted` | Text, secondary text |
| `accent`, `on-accent`, `accent-soft` | Primary actions and highlights |
| `ok`, `warn`, `danger` (each with `-soft`) | Status |
| `hover`, `sel`, `scrim` | Row hover, selection, modal backdrop |

Fonts: `font-sans` (Geist) and `font-mono` (Geist Mono, for amounts, keys and hashes), self-hosted through
`next/font` (`src/ui/fonts.ts`). Extra size: `text-2xs` (11 px
labels).

## Components

| Component | Use |
|---|---|
| `Button`, `IconButton`, `buttonClass()` | `variant` primary / secondary / ghost / danger, `size` sm / md / lg, `loading`, `kbd` hint. `buttonClass()` styles a `<Link>` as a button. |
| `Input`, `Textarea`, `Select`, `Field` | `Input` takes `leading` / `trailing`, `mono`, `dense`, `invalid`. `Field` wires label, hint and error ids: `<Field label='Amount'>{(p) => <Input {...p} />}</Field>`. |
| `Checkbox`, `Toggle` | Native checkbox (switch role for `Toggle`) with `label` / `description`. |
| `Segmented`, `Tabs` | Controlled single choice; arrow keys move. `Tabs` wraps its children in the tab panel. |
| `Stepper` | Wizard steps with done / current state. |
| `Table`, `THead`, `TH`, `TR`, `TD` | Dense table; `TR selected` / `interactive`, `TD numeric` / `mono` / `muted`. |
| `Dialog`, `Drawer` | Native `<dialog>` modals (focus trap, Escape, focus return). `dismissible={false}` keeps them open; `Drawer` side right / left / bottom. Phones get a full-screen dialog. |
| `toast()`, `Toaster` | Mount `<Toaster />` once; call `toast({ title, description, tone })` anywhere. |
| `Tooltip` | Hover / focus hint around one focusable child. |
| `Badge`, `Dot`, `Kbd`, `KbdHint` | Status labels and keyboard hints. |
| `Progress`, `SegmentedProgress`, `Skeleton`, `Spinner` | Loading and progress (one segment per TX). |
| `Callout`, `Stat`, `SummaryRow`, `TokenMark` | Notices, mono figures, summary rows, token avatars. |
| `FileDrop` | Click, keyboard or drag-and-drop file picker. |
| `NeonTail` | An accent light gliding along an element's border (home screen and drawers only). |
