# ADR-0009: Go Single-Binary Brain Core (with Embedded ViteJS + React Web Portal) behind Caddy

- **Status:** Superseded by [ADR-0012](0012-single-process-rust-core-and-native-sync.md) *(Go + CouchDB + Caddy replaced by single-process Rust `braind` with embedded ViteJS/React via `rust-embed`, native WebSocket sync, and direct Cloudflare Origin TLS at ~12–25 MB total RAM)*
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
The system must be **fast, reliable, and lightweight** while concurrently running:
- CouchDB ↔ Canonical Vault bidirectional sync bridge
- Markdown/wikilink/canvas parser & incremental indexer (SQLite WAL + FTS5 + `sqlite-vec`)
- Streamable HTTP MCP server + local Agent REST API
- 24/7 Jev Categorizer Daemon + Auto-Canvas Tree Generator
- Automated Git snapshot & backup worker
- Living Brain Web Portal (Reader, CodeMirror 6 Editor, WebGL Graph View, Interactive Knowledge Tree, `.canvas` viewer, Jev Triage, Agent Inspector)

Heavy Node/Python multi-container stacks consume 1.5–3 GB RAM idle and add extra processes to monitor. Since `braind` (Go) already parses Markdown into cached HTML (`rendered_html` in SQLite), running a separate Node/Bun SSR server just for HTML templating is unnecessary overhead. Furthermore, the owner is fluent in **React**, maximizing implementation velocity across both the web portal and TypeScript Obsidian plugin.

## Decision
Run **zero Node/Bun processes on the VPS**—embed a static **ViteJS + React** build directly inside the single Go binary behind Caddy:

1. **`braind` — Single-Binary Go Brain Core (~40–60 MB RAM):**
   - Compiles to one static binary managed by `systemd`, embedding `brain-web/dist/` via `//go:embed`.
   - Subsystems running as supervised goroutines with graceful shutdown:
     - **Sync Bridge:** CouchDB `_changes` stream ↔ `fsnotify` Canonical Vault watcher + `_conflicts/` Auto-Forker.
     - **Parser & Indexer:** Goldmark Markdown AST + YAML frontmatter + Obsidian wikilink/callout/Mermaid/LaTeX extractor + JSON Canvas parser → SQLite WAL (`modernc.org/sqlite` or `mattn/go-sqlite3` with FTS5 + `sqlite-vec`).
     - **Go HTML Shell Injector (Zero-Runtime SSR):** For initial Public Garden page loads (`/n/:slug`), `braind` injects `<title>`, OpenGraph/Twitter `<meta>` tags, and the pre-rendered cached `<article>` HTML directly from SQLite into Vite's `index.html` via `html/template` (<1ms)—giving instant first-byte SEO & link previews before React hydrates.
     - **Jev Daemon:** Event-driven worker batching calls to TypeSafe AI's Jev API (`Choice`, `Score`, `Noul`) with token-bucket rate limiting and exponential backoff.
     - **Tree & Canvas Projector:** Computes hierarchical tree JSON for the Web Portal and writes deterministic `.canvas` JSON files on taxonomy changes.
     - **Git Historian:** Debounced auto-commits attributed to human vs agent actors + periodic encrypted off-VPS push.
     - **API & MCP Server:** Serves Streamable HTTP MCP (Tailnet-only), local Agent REST API, and Web Portal Backend API (including WebAuthn/Passkey + OAuth sessions).
2. **`brain-web` — ViteJS + React SPA (0 MB extra server RAM, embedded in `braind`):**
   - Built with **Vite + React + TypeScript** (`dist/` compiled cleanly at CI/build time and embedded into `braind`).
   - **Strict Route-Splitting (`React.lazy`):** Initial Public Garden reader bundle stays tiny; **CodeMirror 6**, **Mermaid**, **KaTeX**, **WebGL Graph** (`sigma.js` / `cosmos`), **D3 Knowledge Tree**, and the **JSON Canvas 1.0** viewport load strictly on demand (zero editor/studio JS shipped to public visitors).
3. **Thin Obsidian Plugin (`brain-jev-companion`):**
   - Small TypeScript plugin (~50 KB bundled) communicating exclusively with `braind` over Tailscale HTTP—zero local DB, zero duplicated API keys.
4. **Reverse Proxy:** **Caddy** (automatic TLS, HTTP/3, compression, security headers, ~20 MB RAM).

### Total VPS Memory Footprint Target
- `braind` (Go + embedded `brain-web` static assets): ~40–60 MB
- `CouchDB` (tuned single-node for LiveSync): ~150–250 MB
- `Caddy`: ~20 MB
- **Total:** **~210–330 MB RAM** across just **3 OS processes** — runs effortlessly on even a 1–2 GB RAM VPS with massive headroom for Hermes Agent and Stockpick bots.

## Consequences
### Positive
- **Zero Node/Bun runtime on the VPS** (saves ~40–50 MB RAM, eliminates a process hop, and deploys as a single binary + Caddy + CouchDB).
- Full React ecosystem leverage for interactive Graph View, Knowledge Tree, JSON Canvas, CodeMirror 6, and `brain-jev-companion` TypeScript tooling.
- Public Garden pages still get instant HTML & OG social previews via Go's SQLite-backed `index.html` injection.

### Trade-offs
- Requires a Vite frontend build (`npm run build`) prior to compiling `braind` for production releases (dev mode uses Vite HMR proxy to `braind` seamlessly).
- Lightweight vector embeddings are either generated via a tiny embedding API call on note delta (pennies/month) or an embedded ONNX library to keep Go RAM under 60 MB.
