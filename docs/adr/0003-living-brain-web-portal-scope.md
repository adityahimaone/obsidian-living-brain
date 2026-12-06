# ADR-0003: Full Living Brain Web Portal (Fast, Reliable, Lightweight)

- **Status:** Accepted (Exact tech stack & Excalidraw/Dataview rendering open in Round 3)
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
The user wants their Obsidian vault accessible on a custom subdomain with:
- Public read-only access (for opted-in notes) and authenticated online editing (for the owner).
- Interactive **Graph View** and an explicit **Knowledge Tree** visualization.
- **Jev Inbox triage** (reviewing/approving automated classifications) and an **Agent Memory Inspector** (seeing what Hermes, local coding agents, and bots read/wrote).
- Strict non-functional constraints: **fast, reliable, and lightweight** (must not bloat VPS RAM or feel sluggish in the browser).

## Decision
Build a **Full Living Brain Web App** hosted on the VPS behind a reverse proxy on the user's subdomain, designed around four core views:
1. **Reader & Live Markdown Editor:** Instant page loads (pre-rendered/cached HTML for read mode) with on-demand lightweight Markdown editing (e.g., CodeMirror 6) when authenticated, writing cleanly back through the Canonical Vault sync pipeline.
2. **Interactive Knowledge Tree + Graph View:**
   - **Knowledge Tree:** Hierarchical, collapsible, domain-indexed tree view (both sidebar navigation and full-canvas interactive tree map) powered by the Jev-maintained taxonomy.
   - **Graph View:** High-FPS WebGL/Canvas force-directed graph (filtered strictly by Security Zone) supporting local neighborhood view, global view, tag/domain coloring, and instant node jump.
3. **Jev Triage & Categorization Console (Auth-only):** View incoming Inbox notes, see Jev's `Choice` folder predictions + confidence probabilities + `Score` quality/priority + `Noul` flags, and approve/override with one click.
4. **Agent Memory Inspector (Auth-only):** Live activity feed and memory browser showing agent reads/writes, provenance commits (Git diffs), active agent context windows, and quick rollback.

## Performance & Lightweight Guardrails
- No heavy Electron/VNC-in-browser (no Kasm/Obsidian-over-noVNC) as the primary web app—purpose-built web UI with minimal JS payload and low VPS memory footprint.
- Server-side incremental indexing in SQLite (WAL mode) so reads take <20ms and the entire backend fits comfortably in a small VPS memory budget.

## Consequences
### Positive
- Sub-second loads on mobile and desktop browsers, even on modest VPS hardware.
- Unifies human reading/editing, Knowledge Tree exploration, Jev categorization, and Agent Memory oversight in one cohesive control plane.

### Trade-offs
- Obsidian-specific plugins (`Excalidraw`, `Dataview`, `Bases`, `Mermaid`) do not execute natively in a custom web app; Round 3 will define exactly which ones we render natively on the web vs degrade gracefully.
