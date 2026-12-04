# ₳D₳ Drop

The first and only open-source Airdrop tool for the Cardano Blockchain

<img src='./docs/preview.png' />

## CI / payout regression tests

See [docs/payout-ci.md](./docs/payout-ci.md) for unit tests and the live Cardano preprod chained-payout workflow.

## Chain provider

Chain data comes from a Blockfrost-compatible API (Demeter by default). See [docs/chain-provider.md](./docs/chain-provider.md) for environment variables and setup.

## UI (Console design system)

New UI is built with Tailwind v4 and the components in `src/ui/` (import from `@/ui`). The legacy styled-components UI still renders alongside it until it is removed.

- **Gallery:** `/ui` shows every component (`/ui?view=both` puts light and dark side by side). Local dev and Vercel Preview only; it 404s in production.
- **Opt in:** wrap a new screen's root in `className='console'`. That applies the Console base styles (font, colors, resets, focus ring) only inside it, so legacy pages stay unchanged. Tailwind's preflight is not loaded.
- **Tokens** (`src/app/globals.css`) are Tailwind colors: `bg`, `surface`, `surface-2`, `line` (borders), `fg`, `muted`, `accent` / `on-accent` / `accent-soft`, `ok`, `warn`, `danger` (each with `-soft`), `hover`, `sel`, `scrim`. Fonts: `font-sans` (Geist), `font-mono` (Geist Mono, use it for amounts, keys and hashes). Extra text size: `text-2xs` (11px labels).
- **Theme:** follows the OS until toggled; the choice is stored in `localStorage` (`ada-drop:theme`) and applied before paint. Use `<ThemeToggle />` or `useTheme()` (`theme`, `setTheme`, `toggleTheme`, `resetTheme`). Prefer tokens over `dark:`; a `.light` / `.dark` class on any element forces a theme for that subtree.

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
| `Progress`, `SegmentedProgress`, `Skeleton`, `Spinner` | Loading and progress (one segment per TX batch). |
| `Callout`, `Stat`, `SummaryRow`, `TokenMark` | Notices, mono figures, summary rows, token avatars. |
| `FileDrop` | Click, keyboard or drag-and-drop file picker. |
