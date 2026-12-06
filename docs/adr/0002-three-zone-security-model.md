# ADR-0002: Three-Zone Security Model & Default-Deny Privacy Boundaries

- **Status:** Accepted — Amended by [ADR-0013](0013-full-vault-lock-and-password-passkey-auth.md) (Full Vault Lock Gate on `https://notes.adityahimaone.space` gates all web content behind owner auth; `vault-only` airgap & internal `zone` classification preserved)
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
The existing vault mixes high-sensitivity directories (`Keys/`, `Finance/`, `Personal/`, `Trading/`, `Work/`) alongside shareable/agent-relevant knowledge (`Skills/`, `Skills Hermes/`, `Hermes Agent/`, `Dev/`, `Stockpick/`, `CPNS-2026/`).

Exposing the vault on a web subdomain and granting read/write access to both local and autonomous AI agents creates severe blast-radius risks (secret exfiltration, accidental publication of private/financial notes, prompt-injection leakage across zones).

## Decision
Every note and folder in the Canonical Vault is classified into one of **three strict Security Zones**, enforced with **default-deny**:

1. **`vault-only` (Hard Isolation):**
   - Explicitly includes `Keys/`, `Finance/`, and any path/tag matching secret patterns (e.g., `.env`, `*.key`, `security: vault-only`).
   - **Web Portal:** Never loaded, never indexed, never served—even to authenticated web sessions (unless explicitly overridden in a separate future vault).
   - **Agents & Jev API:** Hard-blocked at the filesystem/index/API gateway layer. Never embedded into vector stores, never sent to external APIs (including Jev/LLMs), never returned by MCP.
2. **`private` (Default for all notes):**
   - Accessible on the Web Portal **only** after strong owner authentication (e.g., Cloudflare Access / Authelia / Tailscale Identity / Passkey).
   - Accessible to AI agents only according to explicit per-agent scope rules (to be locked in Round 2).
3. **`public` (Explicit Opt-In Public Garden):**
   - A note is published to the unauthenticated subdomain **if and only if** it has explicit `publish: true` (or `zone: public`) in YAML frontmatter AND is NOT inside any `vault-only` or blocked folder.
   - Public Graph View and Knowledge Tree are projected strictly from the `public` subgraph—private node titles, link counts, and orphan edges are completely stripped before reaching the client (zero metadata leakage).

## Consequences
### Positive
- Eliminates accidental leaks of API keys, financial records, or private thoughts onto the public web or into third-party AI APIs (like Jev or LLM providers).
- Safe to share your subdomain publicly as a digital garden / portfolio / knowledge tree while using the exact same URL (once signed in) as your private second brain.

### Trade-offs
- Requires a **Zone Policy Gatekeeper** at the single ingestion/indexing boundary so neither the Web App, the Graph engine, the MCP server, nor the Jev Classifier can bypass zone checks.
- Cross-zone wikilinks (e.g., a `public` note linking to a `private` note) must degrade gracefully into plain unlinked text on the public site rather than leaking target titles or dead-link hints.
