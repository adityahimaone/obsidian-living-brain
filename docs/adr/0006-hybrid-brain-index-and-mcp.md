# ADR-0006: Lightweight Hybrid Brain Index (SQLite FTS5 + sqlite-vec + Graph + Jev Router)

- **Status:** Accepted
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
Currently, `.evomem.db` (227 MB) sits inside the local macOS Obsidian vault root. Replicating a large binary database across devices breaks sync reliability, while heavyweight vector DB stacks (Elasticsearch, Qdrant clusters, Neo4j) violate the strict **fast, reliable, and lightweight** VPS constraint.

Agents need both pinpoint lexical lookup (exact commands, tickers, error strings), semantic recall (conceptual memory), structural traversal (wikilinks, backlinks, Knowledge Tree hierarchy), and fast intent routing.

## Decision
Build a single **Hybrid Brain Index** inside the VPS Brain Core backed by **SQLite (WAL mode)** stored strictly outside the synced vault (`/var/lib/brain/index.db`):
1. **Layer 1 — Lexical Search (SQLite FTS5):** BM25-ranked full-text search across title, aliases, frontmatter, headings, and body chunks (<5ms latency).
2. **Layer 2 — Semantic Recall (`sqlite-vec`):** Compact quantized vector embeddings over chunked notes (recomputed incrementally only when a note's content hash changes; optional one-time import/sunset of legacy `.evomem.db`).
3. **Layer 3 — Structural Knowledge Graph & Tree Tables:** Relational tables for `nodes`, `edges` (wikilinks, embeds, parent-child tree edges), `tags`, `frontmatter_kv`, and `security_zone`—powering both instant Graph View APIs and multi-hop agent context expansion (e.g., "note + 1-hop backlinks + parent tree branch").
4. **Layer 4 — Jev System-1 Retrieval Router:** For ambiguous or broad agent queries, optional fast Jev `Choice`/`Score` reranking over candidate tree branches or retrieved chunks to pick the highest-signal notes without burning heavy LLM context tokens.
5. **Dual Access Protocol:**
   - **Remote MCP Server (Streamable HTTP over Tailscale):** Consumed by Antigravity, Claude Code, Codex, and Cursor (`search_memory`, `get_note`, `traverse_graph`, `get_tree_branch`, `write_memory`, `propose_edit`, `jev_classify`).
   - **Local HTTP/Unix Socket API:** Consumed by 24/7 VPS agents (Hermes Agent, Stockpick/Trading bots) and the Web Portal.

## Consequences
### Positive
- Zero external database servers to manage beyond CouchDB (LiveSync) + single-file SQLite WAL.
- Sub-20ms hybrid queries with ~40–80MB RAM footprint; trivial daily `.backup` snapshots.
- Every query filters by `security_zone` and `agent_acl` **inside SQL** before results ever leave the engine.

### Trade-offs
- Embedding generation needs either a lightweight local quantized model (e.g., ONNX MiniLM / Nomic) or a fast cheap embedding API call on note delta (decided alongside stack in Round 3).
