# ADR-0015: Headless UI SDK, Editorial Ordered Dither & Viewport Gesture Isolation

- **Status:** Accepted (Refines [ADR-0003](0003-living-brain-web-portal-scope.md) and [ADR-0010](0010-obsidian-web-fidelity.md))
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
`brain-web` is an embedded Vite + React SPA compiled directly into `braind` (`rust-embed`). While v1 proved out the functional routes (Reader, Editor, Graph, Canvas, D3 Tree, Studio), the v2 `/grill-with-docs` design & engineering review identified four UX and craft requirements essential for a daily-driver personal knowledge environment:
1. **Accessible Interactive Primitives Without Bloat:** Modals (Security/Passkeys, Command Palette), tabs (Studio), popovers, tooltips, and disclosures need strict keyboard navigation, focus trapping, ARIA roles, and dismiss behavior without pulling in a heavy component-styling framework.
2. **Distinctive Editorial Visual Identity (Not Generic AI Chrome):** Preserving the Warm Paper (`#faf9f6` / `#161614` / `#1d4ed8`) and Obsidian Ink (`#0d0e11` / `#f1efe9` / `#60a5fa`) palette while introducing tactile, print-inspired **ordered dithering**—applied with strict restraint so long-form reading stays razor-sharp.
3. **High-Craft Interaction Physics:** Eliminating sluggish generic transitions (`transition: all`, `ease-in`, `scale(0)` pops, slow command-palette animations, sticky hover transforms on touch devices) in favor of Emil Kowalski's crisp, responsive interaction craft.
4. **Trackpad Pinch-to-Zoom Bug on Interactive Viewports:** On macOS/Windows trackpads, pinching over the WebGL Graph, JSON Canvas viewer, or D3 Knowledge Tree triggered browser-level page zoom (`visualViewport.scale !== 1`) instead of zooming the internal diagram canvas around the cursor.

## Decision

### 1. Headless Accessible UI Primitives (`@ui-sdk/react` + `@ui-sdk/core`)
- Adopt **Vercel Labs UI SDK** (`@ui-sdk/react` and `@ui-sdk/core`) as the foundation for interactive primitives across `brain-web`.
- Wrap primitives cleanly under `src/components/ui/` (Dialog, Tabs, Popover, Tooltip with instant-subsequent hover group timing, Collapsible/Accordion, Button, Input, Field) styled purely with our semantic Warm Paper / Obsidian Ink CSS custom properties in `src/styles/tokens.css`.
- Refactor Lock Screen / Security & Passkeys dialogs, Command Palette (`Cmd+K`), Studio tabs, and Sidebar disclosures onto these accessible primitives.

### 2. Theme-Aware Ordered Dither Engine (`dithercn.dev`) with Editorial Restraint
- Integrate a lightweight **ordered-dither engine** (Bayer 8x8 / halftone WebGL shader with static SVG/CSS ordered-dither fallback in `src/lib/dither/` + `DitherSurface.tsx`, modeled on `dithercn.dev`) with zero external runtime weight.
- Bind dither colors directly to theme-reactive CSS tokens (`--dither-ink`, `--dither-paper`, `--dither-accent`) so Light (Warm Paper) and Dark (Obsidian Ink) theme toggles update the dither live.
- Enforce performance and accessibility guardrails:
  - **`IntersectionObserver` Offscreen Pause:** WebGL animation loops pause automatically when a dither surface leaves the viewport or the tab is hidden (`document.hidden`).
  - **`prefers-reduced-motion`:** Automatically degrades to a crisp static ordered-dither pattern with zero frame loop.
- **Editorial Atmospheric Restraint Policy:**
  - **Applied to:** Auth Lock Screen backdrop, Owner Dashboard hero surface, subtle low-contrast backdrops on empty Graph View & JSON Canvas workspaces, Per-Device Sync dithered progress bars (`100%`, `80%`, etc.), and dithered loading skeletons.
  - **Strictly prohibited behind prose:** Note reading panes, Markdown callouts, tables, and CodeMirror editor surfaces remain on clean, flat Warm Paper / Obsidian Ink for maximum legibility.

### 3. Emil Kowalski Interaction Craft Standards
All CSS and React interaction code in `brain-web` enforces the following non-negotiable rules:
- **Motion Curves:** Standardize on `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`, and `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)`. Never use `ease-in` on UI transitions.
- **Explicit Property Transitions Only:** **Zero `transition: all`** anywhere in stylesheets—always enumerate exact composited properties (`transform`, `opacity`, `background-color`, `border-color`).
- **Tactile Press & Natural Scale Entries:**
  - Interactive buttons and actionable cards respond with `transform: scale(0.97)` on `:active`.
  - **Zero `scale(0)`** entrances—popovers and dialogs enter from `scale(0.95); opacity: 0` with origin-aware `transform-origin`.
- **Instant High-Frequency Tools:** **Zero open/close animation on `Cmd+K` Command Palette** so keyboard power-users never wait on motion to navigate.
- **Pointer-Aware Hover Gating:** All hover elevation/transform states are wrapped in `@media (hover: hover) and (pointer: fine)` so touch devices never suffer sticky hover states.
- **Iconography & Tabular Numerals:** Crisp custom/inline SVG icons only (no emoji chrome in UI controls) and `font-variant-numeric: tabular-nums` on sync percentages, sequence counters, and telemetry metrics.

### 4. Trackpad Pinch-to-Zoom Isolation (`useViewportZoomGuard`)
Create a shared `useViewportZoomGuard(containerRef, { onZoom, onPan })` hook wired into **all three** spatial exploration viewports (**Graph View `/graph`**, **JSON Canvas Viewer `/canvas/:slug`**, and **D3 Knowledge Tree `/tree`**):
- **Non-Passive `wheel` Interception:** Registers a native `wheel` event listener with `{ passive: false }` directly on the interactive viewport element, calling `e.preventDefault()` and `e.stopPropagation()` whenever wheel/pinch input targets the canvas—preventing macOS/Windows trackpad pinch gestures (`e.ctrlKey === true`) from zooming the browser page (`window.visualViewport.scale` stays locked at `1`) and routing the zoom delta smoothly around the pointer coordinates.
- **Safari Gesture Interception:** Registers `{ passive: false }` listeners for Safari's proprietary `gesturestart`, `gesturechange`, and `gestureend` events, calling `e.preventDefault()` and forwarding scale deltas to the viewport zoom controller.
- **CSS Containment:** Interactive viewport containers enforce `touch-action: none` and `overscroll-behavior: contain` to block browser rubber-band navigation and touch-pinch zoom bleed.
- **Explicit Zoom Controls:** Each spatial view pairs gesture isolation with a crisp zoom toolbar (`-`, `100%`, `+`, `Fit`) for mouse, keyboard, and accessibility parity.

## Consequences

### Positive
- **Native-Feeling Spatial Navigation:** Trackpad pinch-to-zoom works smoothly and predictably inside Graph, Canvas, and D3 Tree on macOS Safari/Chrome/Brave and Windows without ever warping the surrounding browser shell.
- **Editorial Craft Without Bundle Bloat:** Headless `@ui-sdk` primitives + custom lightweight dither shader + strict `React.lazy` route splitting keep initial `brain-web` JS lean while delivering WCAG-compliant keyboard/focus behavior and tactile polish.
- **Battery & Accessibility Friendly:** Offscreen WebGL pausing, `prefers-reduced-motion` fallbacks, and pointer-capability media queries protect mobile battery life and motion-sensitive users.

### Trade-offs
- **Strict CSS Hygiene Required:** Automated QA and review gates must check for regressions such as `transition: all`, `scale(0)`, or missing `{ passive: false }` on spatial wheel listeners.
- **Manual Token Styling Over Headless Primitives:** Using headless `@ui-sdk` requires maintaining clean token-driven stylesheets in `src/components/ui/`, which trades a small amount of upfront CSS authoring for complete aesthetic ownership and zero third-party CSS overrides.
