# Edgeless Design System (`DESIGN.md`)

> Derived from **GetDesign.md** (`notion` + `cursor` light-studio blend) and **Effect Atlas** (`effect-atlas/effect-atlas`) motion primitives.

## 1. Visual Direction
- **Aesthetic**: Warm, tactile, studio-grade light productivity workspace — calm paper surfaces that stay quiet behind user content (infinite canvas, mindmaps, PDFs, photos, notes) while feeling crisp, dimensional, and intentional.
- **Hierarchy (Notion)**: Clean sans-serif rhythm, disciplined spacing, restrained borders, unmistakable interactive blue accent (`#0075DE`) reserved for primary CTAs, active navigation, and focus rings.
- **Materiality (Cursor)**: Warm stone-paper canvas (`#F7F7F4`), soft tray/sidebar (`#F2F1EC`), elevated pure-white surfaces (`#FFFFFF`), warm obsidian ink (`#26251E`), and warm hairlines (`#E6E5E0`) instead of sterile cold grays.

## 2. Color Tokens
| Token | Value | Usage |
|---|---|---|
| `--bg` | `#F7F7F4` | Main workspace canvas, login stage |
| `--bg-subtle` | `#F2F1EC` | Sidebar, recessed wells, subtle chip backgrounds |
| `--surface` | `#FFFFFF` | Cards, dialogs, floating controls, inputs |
| `--surface-glass` | `rgba(255, 255, 255, 0.86)` | Frosted topbars, mobile tab bar (`backdrop-filter: blur(14px)`) |
| `--ink` | `#26251E` | Primary headings, labels, body |
| `--ink-secondary` | `#5A5852` | Secondary copy, nav labels |
| `--muted` | `#807D72` | Timestamps, hints, captions |
| `--line` | `#E6E5E0` | Primary 1px hairline borders |
| `--line-soft` | `#EFEEE8` | Subtle inner dividers |
| `--line-strong` | `#CFCDC4` | Hover/interactive borders |
| `--accent` | `#0075DE` | Primary CTA, active indicators, links |
| `--accent-hover` | `#005BAB` | Primary hover/active |
| `--accent-soft` | `#EBF5FF` | Active nav/pill tint, subtle badges |
| `--accent-ring` | `rgba(0, 117, 222, 0.24)` | Soft focus ring halo |
| `--success` / `--success-soft` | `#16804B` / `#E8F7EE` | Live synced state, positive feedback |
| `--warning` / `--warning-soft` | `#B25E09` / `#FEF4E6` | Connecting / license / caution states |
| `--error` / `--error-soft` | `#C9373D` / `#FDEEEF` | Destructive actions, errors, offline |

## 3. Typography & Radii
- **UI Font**: `"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif` with `-webkit-font-smoothing: antialiased`.
- **Mono Font**: `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` for tokens, shortcuts (`<kbd>`), URLs, and code.
- **Numerals**: `font-variant-numeric: tabular-nums` for timestamps, file sizes, and counts.
- **Radii**: `7px` controls/inputs, `10px` nav items/menus, `14px` cards, `18px` dialogs/login card, `999px` pills/badges.

## 4. Elevation (Effect Atlas Multi-Layer Hairline Shadows)
- `--shadow-xs`: `0 1px 2px rgba(38, 37, 30, 0.04)`
- `--shadow-sm`: `0 0 0 1px rgba(38, 37, 30, 0.05), 0 2px 8px -1px rgba(38, 37, 30, 0.06)`
- `--shadow-md`: `0 0 0 1px rgba(38, 37, 30, 0.06), 0 10px 24px -6px rgba(38, 37, 30, 0.10), 0 3px 8px -2px rgba(38, 37, 30, 0.05)`
- `--shadow-lg`: `0 0 0 1px rgba(38, 37, 30, 0.06), 0 22px 44px -8px rgba(38, 37, 30, 0.16), 0 6px 14px -2px rgba(38, 37, 30, 0.06)`

## 5. Motion System (Effect Atlas Principles)
- **Primary Easing**: `--ease-out-expo: cubic-bezier(0.22, 1, 0.36, 1)` (snappy departure, natural settle).
- **Interactive Spring**: `--ease-spring: cubic-bezier(0.16, 1, 0.3, 1)` for panels, drawers, and popovers.
- **Choreography**:
  - **Cards & Lists**: Gentle upward fade (`translateY(8px)` -> `0`, `260ms`, capped stagger `<= 220ms` total).
  - **Dialogs & Popovers**: Backdrop blur fade (`180ms`) + surface scale-pop (`scale(0.965) translateY(8px)` -> `1`, `240ms`).
  - **Transfer Station Drawer**: Slide-in from right (`translateX(20px)` -> `0`, `280ms var(--ease-out-expo)`).
  - **Tactile Feedback**: `160ms` hover elevation on cards (`translateY(-2px)`), `scale(0.975)` button active press, `420ms` smooth gallery image zoom (`scale(1.035)`), subtle breathing pulse ring on connecting sync status.
  - **Reduced Motion**: `@media (prefers-reduced-motion: reduce)` turns off all transforms and animations cleanly.
