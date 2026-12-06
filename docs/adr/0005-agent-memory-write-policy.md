# ADR-0005: Agent Memory Write-Policy, Scoped Namespaces, and Staged Proposals

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
Two distinct agent fleets interact with the vault:
- **Local Coding Agents:** Antigravity, Claude Code, Codex, Cursor (via MCP over Tailscale).
- **24/7 Autonomous VPS Agents:** Hermes Agent, Stockpick/Trading bots, and scheduled cron jobs.

Unrestricted agent write access risks hallucinated overwrites, formatting destruction, or prompt-injection corruption of human-authored notes. Conversely, read-only access prevents the vault from functioning as a true living agent memory.

## Decision
1. **Scoped Direct-Write Namespaces:**
   - Agents receive scoped API tokens/identities (`agent_id`, allowed prefixes, read/write capabilities).
   - Agents may **directly create/append/update** notes only inside designated write namespaces:
     - `00-Inbox/` (for general captures destined for Jev classification)
     - `40-Agents/Memory/` (persistent agent episodic & semantic memory)
     - `40-Agents/Hermes/` (Hermes Agent workspace)
     - `40-Agents/Stockpick-Daily/` (automated market/stockpick logs)
     - `50-Daily/` (append-only agent summary callouts/sections)
2. **Mandatory Provenance Frontmatter & Git Blame:**
   - Every agent write passes through the Brain Core API/MCP (never raw blind file writes where avoidable) and automatically injects structured provenance frontmatter:
     - `author_type: agent`
     - `author_id: <hermes | claude-code | antigravity | stockpick-bot>`
     - `source_run: <session/job-id>`
     - `updated_at: <ISO-8601>`
     - `confidence: <0.0-1.0>`
   - Every agent write triggers a debounced, attributed Git commit (`agent(hermes): ...`), giving instant diff visibility and 1-command revert.
3. **Staged Proposals for Human-Authored Notes:**
   - When any agent attempts to modify a human-authored note outside its direct-write namespace (e.g., updating a `10-Projects/` spec or `30-Knowledge/` evergreen note), the Brain Core intercepts the write and stores a **Staged Proposal** (unified diff + rationale + `author_id`) in SQLite.
   - Staged Proposals appear in the Web Portal's **Agent Memory Inspector** (and thin Obsidian plugin) for 1-click Approve (applies patch + Git commit), Edit, or Reject.
4. **Hard Zone Enforcement:**
   - All agent tokens are unconditionally denied read/write/search access to `vault-only` (`Keys/`, `Finance/`, secret-tagged notes).

## Consequences
### Positive
- Autonomous agents operate 24/7 at full speed inside their sandboxes while core human knowledge remains tamper-proof.
- Clear audit trail separating human thoughts from AI-synthesized memories.

### Trade-offs
- Requires a lightweight Proposal Queue UI in the Web Portal and an explicit agent token registry.
