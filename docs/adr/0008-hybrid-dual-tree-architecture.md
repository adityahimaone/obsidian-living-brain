# ADR-0008: Hybrid Dual-Tree Architecture (Numbered Disk Spine + Living Multi-Axis Knowledge Tree)

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
The current vault mixes organic, inconsistent directories (`CPNS-2026/`, `New-CPNS-2026/`, `Notes/Back-CPNS/`, `Notes/Dev`, `Notes/Skills`, `Notes/Skills Hermes`, `Notes/Stockpick`, `Notes/Stockpick Daily`, `Notes/Trading`, `Notes/Finance`, `Notes/Keys`, `Notes/Work`, `Notes/Hermes Agent`) alongside static, manually regenerated `.canvas` files (`Knowledge Tree.canvas`, `Skills Knowledge Tree.canvas`).

Purely deep physical folders break links when a note belongs to two domains (e.g., an AI Trading Skill belongs under both `Skills` and `Trading`), while purely flat vaults become unnavigable on mobile and in file explorers.

## Decision
Implement a **Hybrid Dual-Tree** architecture separating **Physical Disk Stability** from **Logical Knowledge Hierarchy**:

1. **Clean Numbered Disk Spine (Physical Layer — 1 Canonical Path per Note):**
   - `00-Inbox/` — Unclassified captures (human + mobile + web + agent drop-zone)
   - `10-Projects/` — Active bounded initiatives (`CPNS-2026/`, active app builds, migrations)
   - `20-Areas/` — Ongoing life/work responsibilities (`Work/`, `Trading/`, `Personal/`, `Meetings/`)
   - `30-Knowledge/` — Evergreen reference, `Dev/`, `Skills/` (unified with `Skills Hermes/`), `Concepts/`
   - `40-Agents/` — Scoped agent workspaces (`Memory/`, `Hermes/`, `Stockpick-Daily/`, `Proposals/`)
   - `50-Daily/` — Chronological daily notes & append-only agent digests
   - `60-Canvases/` — Auto-generated & handcrafted `.canvas` Knowledge Trees (`Knowledge Tree.canvas`, `Skills Knowledge Tree.canvas`, `CPNS Tree.canvas`)
   - `90-Archive/` — Completed projects (`New-CPNS-2026` / `Back-CPNS` consolidated), retired skills, cold logs
   - `_system/` — `Templates/`, `taxonomy.yaml`, `assets/`, `_conflicts/`
   - *(Strictly Outside Shared Vault)* `vault-only` (`Keys/`, `Finance/`) isolated in a separate local/E2EE-only vault.

2. **Multi-Axis Living Knowledge Tree (Logical Layer — Governed by `taxonomy.yaml` & Jev):**
   - Every note carries frontmatter managed by Jev (or overridden by the owner):
     - `tree_path`: canonical logical node (e.g., `engineering/infrastructure/tailscale-mesh`)
     - `tree_facets`: optional secondary branches (e.g., `["agents/memory", "skills/devops"]`)
     - `maturity`: `1..5` (Jev `Score`)
     - `note_type`: `evergreen | project | reference | log | skill | meeting | stockpick | study`
   - The **Tree Projector** in the Go Brain Core materializes the live tree in **three synchronized views**:
     1. **Web Portal Interactive Tree:** Collapsible sidebar tree + full-screen radial/horizontal expandable D3 Knowledge Tree (with live node counts, maturity badges, zone filtering, and instant zoom-to-note).
     2. **Obsidian `.canvas` Auto-Generator:** Automatically regenerates `60-Canvases/Knowledge Tree.canvas` and domain sub-trees (`Skills Knowledge Tree.canvas`, `CPNS Tree.canvas`) using deterministic Dagre/Sugiyama layout—replacing the static manual `regenerate-canvases.sh` script.
     3. **Agent Tree API (`get_tree_branch`):** Allows agents to browse the taxonomy like a filesystem of concepts before loading specific notes, drastically cutting token waste.

## Consequences
### Positive
- Files rarely need to move once placed in a broad Disk Spine bucket, keeping Git diffs clean and wikilinks stable.
- A single note can appear in multiple logical Knowledge Tree branches via `tree_facets` without duplicating `.md` files.
- Obsidian `.canvas` Knowledge Trees stay 100% live and self-updating without manual script runs.

### Trade-offs
- Requires maintaining `_system/taxonomy.yaml` (versioned in Git) as the single source of truth for Jev `Choice` options and Tree node metadata.
