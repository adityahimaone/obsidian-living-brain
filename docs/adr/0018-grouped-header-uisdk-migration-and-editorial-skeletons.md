# ADR-0018: Grouped 4-Item Header IA, 100% `@ui-sdk/react` Control Migration & Layout-Matched Editorial Skeletons

- **Status:** Accepted (Extends [ADR-0003](0003-living-brain-web-portal-scope.md), [ADR-0015](0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md), [ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md), and [ADR-0017](0017-automated-vault-trash-and-hygiene-scanner.md))
- **Date:** 2026-12-07
- **Deciders:** Aditya Himawan

## Context
As `brain-web` matured through v3.0–v3.1 with the 3-Pane Master-Detail explorer, `/browse` Miller Columns, D3 Knowledge Tree, WebGL Graph, JSON Canvas 1.0 viewer, and four Studio workflows (`/studio/hygiene`, `/studio/triage`, `/studio/agents`, `/studio/conflicts`), three interface craft issues emerged during `/grill-with-docs` v3.2 review:
1. **Header Navigation Crowding:** Listing every top-level destination flat in the `AppShell` header produced 9 competing navigation pills (`Dashboard`, `Browse`, `Tree`, `Graph`, `Canvas`, `Hygiene`, `Triage`, `Agents`, `Conflicts`), crowding narrower laptop viewports, obscuring the `Cmd+K` search bar and action buttons, and diluting visual hierarchy between primary browsing and secondary analytical/maintenance tools.
2. **Residual Native Browser Controls Breaking Visual Cohesion:** Although [ADR-0015](0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md) introduced `@ui-sdk/react` for dialogs, tabs, popovers, and tooltips, five raw HTML `<select>` dropdowns, six native `<input type="checkbox">` controls, ad-hoc toggle switches, inline action dropdowns, and browser-style destructive confirmations remained across the Child File Sidebar, Hygiene Scanner, Folder actions, and Studio views. Native `<select>` and checkbox chrome renders inconsistently across macOS Safari, Chrome, Windows, and Linux and breaks both dark-mode Obsidian Ink surfaces and Emil Kowalski motion discipline.
3. **Generic Loading States & Layout Shift (CLS):** Route transitions, pane fetches, spatial graph/tree/canvas hydration, and multi-second Hygiene Scan / bulk Trash operations relied on generic spinners or plain text loading placeholders that caused visible vertical layout shifts (CLS) and gave poor phase feedback during long-running maintenance scans.

## Decision

Standardize `brain-web` v3.2 on a **Grouped 4-Item Header IA**, **100% Zero Native Controls via `@ui-sdk/react`**, and **Layout-Matched Editorial Shimmer & Geometric Loaders**:

### 1. Grouped 4-Item Header Information Architecture (`AppShell`)
Collapse the crowded 9-pill header bar into **4 calm, semantically grouped top-level navigation items** while keeping the highest-frequency browsing workflows 1-click accessible:

```text
[Dashboard]  ·  [Browse]  ·  [Visualize ▾]  ·  [Studio ▾ (N)]
                               │                  │
                               ├─ Tree            ├─ Hygiene & Trash
                               ├─ Graph           ├─ Jev Triage
                               └─ Canvas          ├─ Agent Memory
                                                  └─ Conflicts
```

- **`[Dashboard]`**: Direct 1-click route (`/`) to the Owner Dashboard (dithered hero, Per-Device Sync telemetry cards, quick alerts, recent notes).
- **`[Browse]`**: Direct 1-click route (`/browse`) to the dedicated Miller Columns Explorer ([ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md)), deliberately kept at the top level rather than nested in a menu because folder/file traversal is a daily-driver core action.
- **`[Visualize ▾]`**: `@ui-sdk/react` dropdown menu (`UiMenu`) grouping spatial exploration views: **Knowledge Tree (`/tree`)**, **Global Graph (`/graph`)**, and **Canvases (`/canvas`)**. Highlights active state whenever any child visualization route is open.
- **`[Studio ▾]` with Live Aggregate Badge**: `@ui-sdk/react` dropdown menu (`UiMenu`) grouping owner maintenance & intelligence consoles (**Hygiene & Trash**, **Jev Triage**, **Agent Memory**, **Conflicts**) with a single **live aggregate badge** summing pending triage items, open agent proposals, unresolved conflict forks, and active trash/hygiene alerts (with individual per-item tabular counts inside the dropdown).

### 2. 100% Zero Native Controls (`@ui-sdk/react` Complete Migration)
Eliminate every remaining unstyled native form/menu control across `brain-web` in favor of accessible, token-styled `@ui-sdk/react` wrappers in `src/components/ui/`:

| Legacy Native / Ad-Hoc Control | `@ui-sdk/react` Wrapper | Target Surfaces & Capabilities |
| :--- | :--- | :--- |
| **All 5 remaining `<select>` elements** | **`UiSelect`** (`@ui-sdk/react/select`) | Child File Sidebar sort switcher, Tree/Folder filter pickers, Move-note destination selector, Jev Triage taxonomy override picker, Hygiene/Studio filters. Full keyboard arrow/typeahead selection, custom popover surface, checkmarks. |
| **All 6 `<input type="checkbox">` controls** | **`UiCheckbox`** (`@ui-sdk/react/checkbox`) | Child File Sidebar multi-select rows (`Shift+Click` range), Hygiene Scanner 4-category select-all headers with native **`indeterminate` group state**, and individual candidate rows. |
| **Boolean toggle controls** | **`UiSwitch`** (`@ui-sdk/react/switch`) | Hygiene Scanner `Include Jev AI Scoring` toggle, reader/editor view preferences, and security/settings toggles. |
| **Header & contextual folder/note menus** | **`UiMenu`** (`@ui-sdk/react/menu`) | `AppShell` **`Visualize ▾`** and **`Studio ▾`** navigation menus, folder/branch context menus, and note overflow actions with keyboard roving tabindex & escape dismissal. |
| **Destructive confirmations** | **`UiAlertDialog`** (`@ui-sdk/react/alert-dialog`) | Folder soft-delete confirmation, permanent single-item Trash purge, **Empty Trash**, and irreversible security/passkey revocation dialogs (explicit focus trap + non-accidental focus placement). |

- **Visual & Motion Contract:** Every wrapper is styled exclusively via Warm Paper (`#faf9f6` / `#161614` / `#1d4ed8`) and Obsidian Ink (`#0d0e11` / `#f1efe9` / `#60a5fa`) CSS custom properties and strictly obeys Emil Kowalski motion discipline ([ADR-0015](0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md)): `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, origin-aware `scale(0.95); opacity: 0` entry (never `scale(0)`), `scale(0.97)` `:active` press feedback, explicit property transitions only (zero `transition: all`), and `@media (hover: hover) and (pointer: fine)` hover gating.

### 3. Layout-Matched Editorial Shimmer & Geometric Loaders
Replace generic spinners and shifting placeholders with a three-tier editorial loading grammar tuned for zero Cumulative Layout Shift (`CLS = 0`):

1. **Exact-Height Zero-CLS Content Skeletons:**
   - **`NoteReaderSkeleton`**: Matches the exact geometry of the Note Action Toolbar, H1 title line, frontmatter metadata pills, and multi-paragraph editorial reading measure (`max-width` & line-height aligned to real prose).
   - **`ChildListSkeleton`**: Matches Pane 2's breadcrumb header, filter/sort bar, and fixed-height note row anatomy (title + 1-line snippet + tabular badge).
   - **`MillerColumnsSkeleton`**: Mirrors horizontal multi-column `/browse` Miller columns with breadcrumb strip and column dividers.
   - **`DashboardSkeleton`**: Mirrors the Owner Dashboard hero band, Per-Device Sync telemetry card grid, and recent notes list.
   - **`StudioListSkeleton`**: Mirrors Studio header tabs, category summary pills, and triage/hygiene/proposal rows.
   - **Soft Directional Shimmer:** Rendered with a low-contrast directional gradient sweep tied to Warm Paper / Obsidian Ink surface tokens; under `@media (prefers-reduced-motion: reduce)`, shimmer animation stops cleanly and degrades to a crisp static editorial surface tone.
2. **Minimalist Geometric SVG Node Loader (Spatial Viewports):**
   - Used exclusively while hydrating lazy-loaded spatial engines (**Knowledge Tree `/tree`**, **Global Graph `/graph`**, and **JSON Canvas `/canvas/:slug`**).
   - Renders a lightweight geometric node-and-edge vector pulse harmonized with `--dither-ink` / `--dither-accent` (static under `prefers-reduced-motion`), signaling spatial graph computation without generic spinning rings.
3. **Animated Multi-Phase Progress Bar (Hygiene Scan & Trash Operations):**
   - Replaces indeterminate spinners during `POST /api/studio/hygiene/scan` (including `?include_jev=true`) and Trash restore/purge/empty batches.
   - Displays crisp phase labels (e.g., *Scanning vault metadata → Analyzing duplicates & orphans → Scoring with Jev* or *Moving items to Trash Bin → Updating index & sync*) with tabular percentage/count readouts and smooth transform-based progress fill.

## Consequences

### Positive
- **Calm, Uncluttered Header Chrome:** Dropping from 9 flat pills to 4 structured groups restores generous breathing room in `AppShell` across laptop and tablet widths while preserving 1-click access to `Dashboard` and `Browse` and surfacing urgent Studio counts via a single live aggregate badge.
- **Cross-Platform Visual & Keyboard Consistency:** Migrating all `<select>`, `<input type="checkbox">`, switches, menus, and destructive confirmations onto `@ui-sdk/react` guarantees identical Warm Paper / Obsidian Ink rendering, `indeterminate` group semantics, and WCAG keyboard/focus behavior across macOS, Windows, Linux, and mobile browsers.
- **Zero-CLS Perceived Speed:** Exact-height skeletons prevent jarring content jumps during note switching and pane loads, while geometric SVG loaders and multi-phase progress bars give calm, honest feedback during heavier operations.

### Trade-offs
- **Skeleton-to-Layout Maintenance Coupling:** Layout-matched skeletons (`NoteReaderSkeleton`, `ChildListSkeleton`, `MillerColumnsSkeleton`, `DashboardSkeleton`, `StudioListSkeleton`) must stay synchronized with their corresponding live components whenever row heights, toolbar heights, or grid columns change.
- **Zero-Native Enforcement Discipline:** Future feature work and QA reviews must reject newly introduced raw `<select>`, `<input type="checkbox">`, or `window.confirm` calls in favor of `UiSelect`, `UiCheckbox`, `UiSwitch`, `UiMenu`, and `UiAlertDialog`.
