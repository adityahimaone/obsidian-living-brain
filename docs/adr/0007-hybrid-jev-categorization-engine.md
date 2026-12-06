# ADR-0007: Hybrid Jev Categorization Engine (24/7 VPS Daemon + Thin Obsidian/Web Plugin)

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
TypeSafe AI's **Jev** provides ultra-fast, typed "System 1" classification primitives:
- `Choice` (pick 1 of up to 255 options with probabilities & confidence)
- `Score` (rate on a 2–10 ordered ladder with confidence)
- `Noul` (binary truth probability `0.0–1.0`)

Relying purely on an Obsidian desktop plugin means mobile captures, web quick-notes, and 24/7 VPS agent writes (Hermes, Stockpick) remain uncategorized until the desktop app opens. Conversely, having zero Obsidian UI makes manual overrides and inline re-classification clunky.

## Decision
Adopt a **Hybrid Jev Architecture**:
1. **24/7 VPS Jev Categorizer Daemon (Primary Execution):**
   - Subscribes to Canonical Vault write events (filtering out `vault-only` notes unconditionally—they NEVER leave the VPS to Jev API).
   - Evaluates any note in `00-Inbox/` or missing `jev_classified_at` (or explicitly flagged `jev_reclassify: true`) via a single batched Jev API call executing:
     - `Choice("primary_tree_node")`: selects target Knowledge Tree branch from the live taxonomy manifest (`taxonomy.yaml`).
     - `Choice("note_type")`: `evergreen | project | reference | log | skill | meeting | stockpick | study`.
     - `Score("maturity")` (`1–5`): seedling → budding → evergreen → canonical → archive-candidate.
     - `Noul("is_sensitive_candidate")`: safety check flagging accidental secrets/PII so the note is NEVER auto-published.
     - `Noul("suggest_public")`: candidate signal for Public Garden review (still requires explicit human `publish: true`).
   - **Confidence Threshold Routing:**
     - `confidence >= 0.85` AND `is_sensitive_candidate < 0.20`: Auto-applies frontmatter tags, `tree_path`, moves note from `00-Inbox/` to its canonical destination (updating wikilinks safely), logs decision in SQLite, and triggers incremental Knowledge Tree update.
     - `confidence < 0.85` OR sensitive flag triggered: Leaves note in `00-Inbox/`, attaches `jev_suggestion` metadata, and enqueues it in the **Triage Queue**.
2. **Thin Obsidian Plugin + Web Triage Console (Control Plane):**
   - **Obsidian Plugin (`brain-jev-companion`):** Lightweight TypeScript plugin talking to the VPS Brain Core API over Tailscale. Provides command palette actions (`Classify Current Note with Jev`, `Open Triage Queue`, `Approve/Override Tree Placement`, `View Staged Agent Proposals`, `Force Rebuild Knowledge Tree`) without duplicating Jev API keys or taxonomy logic on every device.
   - **Web Triage Console:** Batch-review low-confidence items, inspect probability distributions across top-3 `Choice` candidates, approve/re-route with keyboard shortcuts, and feed corrections back into `taxonomy.yaml` examples.

## Consequences
### Positive
- Every capture—from iPhone, Web Portal, Windows, Mac, or Hermes Agent—is categorized within seconds, 24/7.
- Jev API keys and taxonomy rules live in **one** place (VPS), never duplicated across 4 devices.
- High-confidence notes organize themselves while ambiguous notes never get silently misfiled.

### Trade-offs
- Requires an active internet connection from VPS to TypeSafe AI's Jev API (queued with exponential backoff retry if offline; note safely remains in `00-Inbox/`).
- Auto-moving files must safely update incoming `[[wikilinks]]` or use Obsidian-compatible shortest-path / unique-slug links so backlinks never break.
