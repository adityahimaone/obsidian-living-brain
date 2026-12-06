import type {
  AuthSession,
  CanvasSummary,
  ConflictFork,
  GitCommitEntry,
  GraphResponse,
  JsonCanvasDocument,
  KnowledgeTreeResponse,
  NoteDetail,
  NoteSummary,
  SearchHit,
  StagedProposal,
  StudioActivityResponse,
  TriageItem,
} from '@/types/brain';

const now = new Date();
const ago = (mins: number) => new Date(now.getTime() - mins * 60_000).toISOString();

export const DEMO_NOTES: NoteDetail[] = [
  {
    id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f',
    slug: 'tailscale-wireguard-mesh-architecture',
    rel_path: '30-Knowledge/Dev/tailscale-wireguard-mesh-architecture.md',
    title: 'Tailscale WireGuard Mesh Architecture',
    security_zone: 'public',
    publish: true,
    tree_path: 'engineering/infra',
    tree_facets: ['agents/episodic', 'skills/engineering'],
    note_type: 'evergreen',
    maturity: 4.8,
    author_type: 'human',
    author_id: 'aditya',
    content_sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    word_count: 642,
    tags: ['tailscale', 'architecture', 'networking', 'braind'],
    created_at: ago(4320),
    updated_at: ago(18),
    jev_confidence: 0.96,
    jev_locked: true,
    excerpt: 'Dual-plane network topology separating Cloudflare-fronted Public Garden (:443) from Tailnet Native Sync & MCP (:8787).',
    frontmatter: {
      id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f',
      zone: 'public',
      publish: true,
      tree_path: 'engineering/infra',
      note_type: 'evergreen',
      maturity: 4.8,
      jev_confidence: 0.96,
      jev_locked: true,
    },
    headings: [
      { level: 2, text: 'Dual-Plane Separation', id: 'dual-plane-separation' },
      { level: 2, text: 'Sync Latency Budget', id: 'sync-latency-budget' },
      { level: 2, text: 'Conflict Auto-Fork Invariant', id: 'conflict-auto-fork-invariant' },
    ],
    backlinks: [
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e60',
        slug: 'single-process-rust-braind-design',
        title: 'Single-Process Rust braind Design',
        tree_path: 'engineering/backend',
        edge_type: 'wikilink',
      },
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e61',
        slug: 'jev-system-1-taxonomy-pipeline',
        title: 'Jev System-1 Taxonomy Pipeline',
        tree_path: 'skills/ai-agents',
        edge_type: 'wikilink',
      },
    ],
    outgoing_links: [
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e60',
        slug: 'single-process-rust-braind-design',
        title: 'Single-Process Rust braind Design',
        tree_path: 'engineering/backend',
        edge_type: 'wikilink',
      },
    ],
    raw_markdown: `---
id: 019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f
title: "Tailscale WireGuard Mesh Architecture"
zone: public
publish: true
tree_path: engineering/infra
note_type: evergreen
maturity: 4.8
tags: [tailscale, architecture, networking, braind]
---

## Dual-Plane Separation

The Living Brain separates public reading from private device synchronization across two strict network planes. See [[Single-Process Rust braind Design]] for memory budgets.

> [!info] Zero Public Attack Surface
> Native WebSocket sync (\`:8787/sync/ws\`) and Streamable HTTP MCP (\`:8787/mcp\`) bind exclusively to the WireGuard \`tailscale0\` interface.

\`\`\`mermaid
flowchart LR
  Visitor --> Cloudflare --> BraindTLS["braind :443 (rustls)"]
  Obsidian --> Tailnet["Tailscale WireGuard"] --> Sync["braind :8787/sync/ws"]
\`\`\`

## Sync Latency Budget

Expected round-trip convergence satisfies $T_{\\text{sync}} = T_{\\text{ws}} + T_{\\text{sha256}} < 50\\text{ ms}$ on local fiber.

## Conflict Auto-Fork Invariant

Any write carrying a stale \`base_sha256\` preserves the deterministic winner (\`human > web > jev > agent\`) and forks the losing revision into \`_system/_conflicts/\`.`,
    rendered_html: `
      <h2 id="dual-plane-separation">Dual-Plane Separation</h2>
      <p>The Living Brain separates public reading from private device synchronization across two strict network planes. See <a class="wikilink" data-slug="single-process-rust-braind-design" href="/n/single-process-rust-braind-design">Single-Process Rust braind Design</a> for memory budgets.</p>
      <div class="callout callout-info">
        <div class="callout-title">Zero Public Attack Surface</div>
        <div class="callout-content"><p>Native WebSocket sync (<code>:8787/sync/ws</code>) and Streamable HTTP MCP (<code>:8787/mcp</code>) bind exclusively to the WireGuard <code>tailscale0</code> interface.</p></div>
      </div>
      <pre class="mermaid">flowchart LR
  Visitor --> Cloudflare --> BraindTLS["braind :443 (rustls)"]
  Obsidian --> Tailnet["Tailscale WireGuard"] --> Sync["braind :8787/sync/ws"]</pre>
      <h2 id="sync-latency-budget">Sync Latency Budget</h2>
      <p>Expected round-trip convergence satisfies <span class="math math-inline">T_{\\text{sync}} = T_{\\text{ws}} + T_{\\text{sha256}} &lt; 50\\text{ ms}</span> on local fiber, leaving over 98% of VPS RAM free.</p>
      <h2 id="conflict-auto-fork-invariant">Conflict Auto-Fork Invariant</h2>
      <p>Any write carrying a stale <code>base_sha256</code> preserves the deterministic winner (<code>human &gt; web &gt; jev &gt; agent</code>) and forks the losing revision into <code>_system/_conflicts/</code>.</p>
    `,
  },
  {
    id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e60',
    slug: 'single-process-rust-braind-design',
    rel_path: '30-Knowledge/Dev/single-process-rust-braind-design.md',
    title: 'Single-Process Rust braind Design',
    security_zone: 'public',
    publish: true,
    tree_path: 'engineering/backend',
    tree_facets: ['engineering/infra'],
    note_type: 'evergreen',
    maturity: 4.5,
    author_type: 'human',
    author_id: 'aditya',
    content_sha256: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3000000000000000000000001',
    word_count: 518,
    tags: ['rust', 'sqlite', 'axum', 'architecture'],
    created_at: ago(2880),
    updated_at: ago(45),
    jev_confidence: 0.94,
    jev_locked: false,
    excerpt: 'Collapsing CouchDB, Caddy, and Node into one static ~18 MB Rust binary with embedded Vite assets and SQLite WAL.',
    frontmatter: {
      zone: 'public',
      publish: true,
      tree_path: 'engineering/backend',
      note_type: 'evergreen',
      maturity: 4.5,
    },
    headings: [
      { level: 2, text: 'Why 1 OS Process', id: 'why-1-os-process' },
      { level: 2, text: 'Hybrid RRF Scoring', id: 'hybrid-rrf-scoring' },
    ],
    backlinks: [
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f',
        slug: 'tailscale-wireguard-mesh-architecture',
        title: 'Tailscale WireGuard Mesh Architecture',
        tree_path: 'engineering/infra',
        edge_type: 'wikilink',
      },
    ],
    outgoing_links: [
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f',
        slug: 'tailscale-wireguard-mesh-architecture',
        title: 'Tailscale WireGuard Mesh Architecture',
        tree_path: 'engineering/infra',
        edge_type: 'wikilink',
      },
    ],
    raw_markdown: `## Why 1 OS Process

Eliminating CouchDB's Erlang VM recovers ~200 MB of idle VPS memory while keeping [[Tailscale WireGuard Mesh Architecture]] sub-50ms.

## Hybrid RRF Scoring

Reciprocal Rank Fusion blends FTS5 BM25 and cosine similarity:

$$\\text{RRF}(d) = \\sum_{r \\in \\{\\text{fts}, \\text{vec}\\}} \\frac{1}{k + \\text{rank}_r(d)}$$`,
    rendered_html: `
      <h2 id="why-1-os-process">Why 1 OS Process</h2>
      <p>Eliminating CouchDB's Erlang VM recovers ~200 MB of idle VPS memory while keeping <a class="wikilink" data-slug="tailscale-wireguard-mesh-architecture" href="/n/tailscale-wireguard-mesh-architecture">Tailscale WireGuard Mesh Architecture</a> sub-50ms.</p>
      <h2 id="hybrid-rrf-scoring">Hybrid RRF Scoring</h2>
      <p>Reciprocal Rank Fusion blends FTS5 BM25 and cosine similarity:</p>
      <div class="math math-display">\\text{RRF}(d) = \\sum_{r \\in \\{\\text{fts}, \\text{vec}\\}} \\frac{1}{k + \\text{rank}_r(d)}</div>
    `,
  },
  {
    id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e61',
    slug: 'jev-system-1-taxonomy-pipeline',
    rel_path: '30-Knowledge/Skills/jev-system-1-taxonomy-pipeline.md',
    title: 'Jev System-1 Taxonomy Pipeline',
    security_zone: 'public',
    publish: true,
    tree_path: 'skills/ai-agents',
    tree_facets: ['agents/episodic'],
    note_type: 'skill',
    maturity: 4.2,
    author_type: 'human',
    author_id: 'aditya',
    content_sha256: 'b94a8fe5ccb19ba61c4c0873d391e987982fbbd3000000000000000000000002',
    word_count: 410,
    tags: ['jev', 'taxonomy', 'classification'],
    created_at: ago(1440),
    updated_at: ago(120),
    jev_confidence: 0.91,
    jev_locked: false,
    excerpt: 'Calibrated Choice, Score, and Noul primitives routing inbox notes without generative hallucination.',
    frontmatter: {
      zone: 'public',
      publish: true,
      tree_path: 'skills/ai-agents',
      note_type: 'skill',
      maturity: 4.2,
    },
    headings: [{ level: 2, text: 'Decision Gate', id: 'decision-gate' }],
    backlinks: [],
    outgoing_links: [
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f',
        slug: 'tailscale-wireguard-mesh-architecture',
        title: 'Tailscale WireGuard Mesh Architecture',
        tree_path: 'engineering/infra',
        edge_type: 'wikilink',
      },
    ],
    raw_markdown: `## Decision Gate

Auto-filing activates strictly when \`confidence >= 0.85\` and \`is_sensitive_candidate < 0.20\`. Linked with [[Tailscale WireGuard Mesh Architecture]].`,
    rendered_html: `
      <h2 id="decision-gate">Decision Gate</h2>
      <p>Auto-filing activates strictly when <code>confidence &gt;= 0.85</code> and <code>is_sensitive_candidate &lt; 0.20</code>. Linked with <a class="wikilink" data-slug="tailscale-wireguard-mesh-architecture" href="/n/tailscale-wireguard-mesh-architecture">Tailscale WireGuard Mesh Architecture</a>.</p>
      <div class="callout callout-tip"><div class="callout-title">Human Sovereignty</div><div class="callout-content"><p>Jev may surface a <code>suggest_public</code> badge in Triage, but never flips <code>publish: true</code> autonomously.</p></div></div>
    `,
  },
  {
    id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e62',
    slug: 'idx-banking-momentum-2026-12-06',
    rel_path: '40-Agents/Stockpick-Daily/idx-banking-momentum-2026-12-06.md',
    title: 'IDX Banking Momentum Brief — 2026-12-06',
    security_zone: 'private',
    publish: false,
    tree_path: 'markets/stockpick-daily',
    tree_facets: ['markets/strategies'],
    note_type: 'stockpick',
    maturity: 3.1,
    author_type: 'agent',
    author_id: 'stockpick-bot',
    content_sha256: 'c94a8fe5ccb19ba61c4c0873d391e987982fbbd3000000000000000000000003',
    word_count: 304,
    tags: ['idx', 'stockpick', 'banking'],
    created_at: ago(180),
    updated_at: ago(32),
    jev_confidence: 0.93,
    jev_locked: false,
    excerpt: 'Automated daily screening across BBCA, BMRI, and BBRI with foreign flow divergence markers.',
    frontmatter: {
      zone: 'private',
      publish: false,
      tree_path: 'markets/stockpick-daily',
      note_type: 'stockpick',
      author_type: 'agent',
      author_id: 'stockpick-bot',
      maturity: 3.1,
    },
    headings: [{ level: 2, text: 'Watchlist Signals', id: 'watchlist-signals' }],
    backlinks: [],
    outgoing_links: [],
    raw_markdown: `## Watchlist Signals

- **BBCA**: 20-day breakout with +1.8x volume ratio.
- **BMRI**: Foreign net buy streak 4 sessions.`,
    rendered_html: `
      <h2 id="watchlist-signals">Watchlist Signals</h2>
      <ul>
        <li><strong>BBCA</strong>: 20-day breakout with +1.8x volume ratio.</li>
        <li><strong>BMRI</strong>: Foreign net buy streak 4 sessions.</li>
      </ul>
    `,
  },
  {
    id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e63',
    slug: 'hermes-session-memory-compaction',
    rel_path: '40-Agents/Hermes/hermes-session-memory-compaction.md',
    title: 'Hermes Session Memory Compaction Notes',
    security_zone: 'private',
    publish: false,
    tree_path: 'agents/hermes',
    tree_facets: ['skills/ai-agents'],
    note_type: 'log',
    maturity: 3.4,
    author_type: 'agent',
    author_id: 'hermes',
    content_sha256: 'd94a8fe5ccb19ba61c4c0873d391e987982fbbd3000000000000000000000004',
    word_count: 278,
    tags: ['hermes', 'mcp', 'episodic'],
    created_at: ago(320),
    updated_at: ago(12),
    jev_confidence: 0.89,
    jev_locked: false,
    excerpt: 'Lessons logged over Unix socket MCP regarding get_tree_branch token savings vs raw directory scans.',
    frontmatter: {
      zone: 'private',
      publish: false,
      tree_path: 'agents/hermes',
      note_type: 'log',
      author_type: 'agent',
      author_id: 'hermes',
      maturity: 3.4,
    },
    headings: [{ level: 2, text: 'Token Savings', id: 'token-savings' }],
    backlinks: [],
    outgoing_links: [
      {
        id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e61',
        slug: 'jev-system-1-taxonomy-pipeline',
        title: 'Jev System-1 Taxonomy Pipeline',
        tree_path: 'skills/ai-agents',
        edge_type: 'agent_ref',
      },
    ],
    raw_markdown: `## Token Savings

Using \`get_tree_branch\` before \`search_memory\` cut context tokens by 78% per session.`,
    rendered_html: `
      <h2 id="token-savings">Token Savings</h2>
      <p>Using <code>get_tree_branch</code> before <code>search_memory</code> cut context tokens by 78% per session.</p>
    `,
  },
  {
    id: '019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e64',
    slug: 'cpns-twk-uud-1945-amandemen',
    rel_path: '10-Projects/CPNS-2026/cpns-twk-uud-1945-amandemen.md',
    title: 'CPNS TWK — Ringkasan Amandemen UUD 1945',
    security_zone: 'public',
    publish: true,
    tree_path: 'study/cpns-twk',
    tree_facets: [],
    note_type: 'study',
    maturity: 4.0,
    author_type: 'human',
    author_id: 'aditya',
    content_sha256: 'f94a8fe5ccb19ba61c4c0873d391e987982fbbd3000000000000000000000005',
    word_count: 490,
    tags: ['cpns', 'twk', 'uud-1945'],
    created_at: ago(2100),
    updated_at: ago(240),
    jev_confidence: 0.95,
    jev_locked: true,
    excerpt: 'Timeline 4 tahap amandemen UUD 1945 (1999–2002) beserta pasal kunci yang sering muncul di SKD TWK.',
    frontmatter: {
      zone: 'public',
      publish: true,
      tree_path: 'study/cpns-twk',
      note_type: 'study',
      maturity: 4.0,
    },
    headings: [{ level: 2, text: 'Empat Tahap Amandemen', id: 'empat-tahap-amandemen' }],
    backlinks: [],
    outgoing_links: [],
    raw_markdown: `## Empat Tahap Amandemen

1. **1999** — Pembatasan kekuasaan Presiden (Pasal 7).
2. **2000** — Pemerintahan Daerah & HAM (Pasal 28A–28J).
3. **2001** — Kedaulatan rakyat, MK, DPD.
4. **2002** — MPR, pendidikan 20% APBN.`,
    rendered_html: `
      <h2 id="empat-tahap-amandemen">Empat Tahap Amandemen</h2>
      <ol>
        <li><strong>1999</strong> — Pembatasan kekuasaan Presiden (Pasal 7).</li>
        <li><strong>2000</strong> — Pemerintahan Daerah &amp; HAM (Pasal 28A–28J).</li>
        <li><strong>2001</strong> — Kedaulatan rakyat, MK, DPD.</li>
        <li><strong>2002</strong> — MPR, pendidikan 20% APBN.</li>
      </ol>
    `,
  },
];

export const DEMO_TREE: KnowledgeTreeResponse = {
  version: 1,
  total_notes: DEMO_NOTES.length,
  roots: [
    {
      id: 'engineering',
      label: 'Engineering & Dev',
      color: '#2563EB',
      disk_dir: '30-Knowledge/Dev',
      description: 'Systems architecture, Rust core, Tailscale networking, and web craft.',
      note_count: 2,
      avg_maturity: 4.65,
      notes: [],
      children: [
        {
          id: 'engineering/infra',
          label: 'Infrastructure & VPS',
          color: '#2563EB',
          description: 'Linux, Cloudflare Origin TLS, Tailscale, deployments.',
          note_count: 1,
          avg_maturity: 4.8,
          children: [],
          notes: [
            {
              id: DEMO_NOTES[0].id,
              slug: DEMO_NOTES[0].slug,
              title: DEMO_NOTES[0].title,
              maturity: 4.8,
              note_type: 'evergreen',
              security_zone: 'public',
              author_type: 'human',
              is_primary: true,
            },
          ],
        },
        {
          id: 'engineering/backend',
          label: 'Backend & Systems',
          color: '#2563EB',
          description: 'Rust, Axum, SQLite WAL, FTS5, distributed sync.',
          note_count: 1,
          avg_maturity: 4.5,
          children: [],
          notes: [
            {
              id: DEMO_NOTES[1].id,
              slug: DEMO_NOTES[1].slug,
              title: DEMO_NOTES[1].title,
              maturity: 4.5,
              note_type: 'evergreen',
              security_zone: 'public',
              author_type: 'human',
              is_primary: true,
            },
          ],
        },
      ],
    },
    {
      id: 'skills',
      label: 'Skills & Playbooks',
      color: '#7C3AED',
      disk_dir: '30-Knowledge/Skills',
      description: 'Reusable playbooks for AI agents, design craft, and engineering SOPs.',
      note_count: 1,
      avg_maturity: 4.2,
      notes: [],
      children: [
        {
          id: 'skills/ai-agents',
          label: 'Agent Skills & Prompts',
          color: '#7C3AED',
          description: 'Jev taxonomy routing, MCP workflows, agent skills.',
          note_count: 1,
          avg_maturity: 4.2,
          children: [],
          notes: [
            {
              id: DEMO_NOTES[2].id,
              slug: DEMO_NOTES[2].slug,
              title: DEMO_NOTES[2].title,
              maturity: 4.2,
              note_type: 'skill',
              security_zone: 'public',
              author_type: 'human',
              is_primary: true,
            },
          ],
        },
      ],
    },
    {
      id: 'markets',
      label: 'Trading & Stockpick',
      color: '#059669',
      disk_dir: '20-Areas/Trading',
      description: 'Daily equity screening, watchlists, and quantitative strategies.',
      note_count: 1,
      avg_maturity: 3.1,
      notes: [],
      children: [
        {
          id: 'markets/stockpick-daily',
          label: 'Daily Stockpicks',
          color: '#059669',
          disk_dir: '40-Agents/Stockpick-Daily',
          description: 'Automated daily market briefs from stockpick-bot.',
          note_count: 1,
          avg_maturity: 3.1,
          children: [],
          notes: [
            {
              id: DEMO_NOTES[3].id,
              slug: DEMO_NOTES[3].slug,
              title: DEMO_NOTES[3].title,
              maturity: 3.1,
              note_type: 'stockpick',
              security_zone: 'private',
              author_type: 'agent',
              is_primary: true,
            },
          ],
        },
      ],
    },
    {
      id: 'study',
      label: 'Study & Exams',
      color: '#D97706',
      disk_dir: '10-Projects/CPNS-2026',
      description: 'CPNS 2026 TWK, TIU, and TKP structured notes.',
      note_count: 1,
      avg_maturity: 4.0,
      notes: [],
      children: [
        {
          id: 'study/cpns-twk',
          label: 'CPNS — TWK',
          color: '#D97706',
          description: 'Wawasan Kebangsaan, Pancasila, UUD 1945, NKRI.',
          note_count: 1,
          avg_maturity: 4.0,
          children: [],
          notes: [
            {
              id: DEMO_NOTES[5].id,
              slug: DEMO_NOTES[5].slug,
              title: DEMO_NOTES[5].title,
              maturity: 4.0,
              note_type: 'study',
              security_zone: 'public',
              author_type: 'human',
              is_primary: true,
            },
          ],
        },
      ],
    },
    {
      id: 'agents',
      label: 'Agent Memory & Ops',
      color: '#DB2777',
      disk_dir: '40-Agents/Memory',
      description: 'Hermes logs, episodic learnings, and cross-agent memory.',
      note_count: 1,
      avg_maturity: 3.4,
      notes: [],
      children: [
        {
          id: 'agents/hermes',
          label: 'Hermes Agent',
          color: '#DB2777',
          disk_dir: '40-Agents/Hermes',
          description: 'Hermes runtime notes and lessons learned.',
          note_count: 1,
          avg_maturity: 3.4,
          children: [],
          notes: [
            {
              id: DEMO_NOTES[4].id,
              slug: DEMO_NOTES[4].slug,
              title: DEMO_NOTES[4].title,
              maturity: 3.4,
              note_type: 'log',
              security_zone: 'private',
              author_type: 'agent',
              is_primary: true,
            },
          ],
        },
      ],
    },
  ],
};

export const DEMO_GRAPH: GraphResponse = {
  nodes: DEMO_NOTES.map((n) => ({
    id: n.id,
    slug: n.slug,
    title: n.title,
    tree_path: n.tree_path,
    domain: (n.tree_path || 'inbox').split('/')[0],
    maturity: n.maturity,
    note_type: n.note_type,
    security_zone: n.security_zone,
    author_type: n.author_type,
    author_id: n.author_id,
  })),
  edges: [
    { source: DEMO_NOTES[0].id, target: DEMO_NOTES[1].id, edge_type: 'wikilink', weight: 2 },
    { source: DEMO_NOTES[2].id, target: DEMO_NOTES[0].id, edge_type: 'wikilink', weight: 1 },
    { source: DEMO_NOTES[4].id, target: DEMO_NOTES[2].id, edge_type: 'agent_ref', weight: 1 },
    { source: DEMO_NOTES[3].id, target: DEMO_NOTES[4].id, edge_type: 'facet', weight: 1 },
  ],
};

export const DEMO_CANVASES: CanvasSummary[] = [
  {
    slug: 'knowledge-tree',
    title: 'Knowledge Tree.canvas',
    rel_path: '60-Canvases/Knowledge Tree.canvas',
    security_zone: 'public',
    node_count: 7,
    edge_count: 5,
    updated_at: ago(14),
  },
  {
    slug: 'skills-knowledge-tree',
    title: 'Skills Knowledge Tree.canvas',
    rel_path: '60-Canvases/Skills Knowledge Tree.canvas',
    security_zone: 'public',
    node_count: 4,
    edge_count: 3,
    updated_at: ago(65),
  },
];

export const DEMO_CANVAS_DOC: JsonCanvasDocument = {
  slug: 'knowledge-tree',
  title: 'Knowledge Tree.canvas',
  rel_path: '60-Canvases/Knowledge Tree.canvas',
  nodes: [
    {
      id: 'root',
      type: 'text',
      x: 40,
      y: 220,
      width: 260,
      height: 120,
      color: '#1D4ED8',
      text: '## Living Brain Root\nAuto-projected from `_system/taxonomy.yaml` + SQLite WAL index.',
    },
    {
      id: 'grp-eng',
      type: 'group',
      x: 380,
      y: 20,
      width: 440,
      height: 280,
      color: '#2563EB',
      label: 'Engineering & Dev',
    },
    {
      id: 'f-ts',
      type: 'file',
      x: 410,
      y: 70,
      width: 380,
      height: 85,
      file: '30-Knowledge/Dev/tailscale-wireguard-mesh-architecture.md',
      slug: 'tailscale-wireguard-mesh-architecture',
      color: '#2563EB',
    },
    {
      id: 'f-rust',
      type: 'file',
      x: 410,
      y: 185,
      width: 380,
      height: 85,
      file: '30-Knowledge/Dev/single-process-rust-braind-design.md',
      slug: 'single-process-rust-braind-design',
      color: '#2563EB',
    },
    {
      id: 'grp-skills',
      type: 'group',
      x: 380,
      y: 340,
      width: 440,
      height: 190,
      color: '#7C3AED',
      label: 'Skills & Playbooks',
    },
    {
      id: 'f-jev',
      type: 'file',
      x: 410,
      y: 390,
      width: 380,
      height: 95,
      file: '30-Knowledge/Skills/jev-system-1-taxonomy-pipeline.md',
      slug: 'jev-system-1-taxonomy-pipeline',
      color: '#7C3AED',
    },
    {
      id: 'lnk-spec',
      type: 'link',
      x: 40,
      y: 400,
      width: 260,
      height: 95,
      url: 'https://jsoncanvas.org/spec/1.0/',
      label: 'JSON Canvas 1.0 Spec',
    },
  ],
  edges: [
    { id: 'e1', fromNode: 'root', fromSide: 'right', toNode: 'grp-eng', toSide: 'left', label: 'primary' },
    { id: 'e2', fromNode: 'root', fromSide: 'right', toNode: 'grp-skills', toSide: 'left', label: 'playbooks' },
    { id: 'e3', fromNode: 'f-ts', fromSide: 'bottom', toNode: 'f-rust', toSide: 'top', label: 'wikilink' },
    { id: 'e4', fromNode: 'f-jev', fromSide: 'top', toNode: 'f-ts', toSide: 'bottom', label: 'routes' },
    { id: 'e5', fromNode: 'root', fromSide: 'bottom', toNode: 'lnk-spec', toSide: 'top', label: 'format' },
  ],
};

export const DEMO_TRIAGE: TriageItem[] = [
  {
    id: 101,
    note_id: '019b8f2a-9999-7a2e-9b10-000000000101',
    slug: 'sqlite-wal-checkpoint-tuning',
    title: 'SQLite WAL Checkpoint Tuning on 1GB VPS',
    rel_path: '00-Inbox/sqlite-wal-checkpoint-tuning.md',
    excerpt: 'Notes on wal_autocheckpoint=1000, busy_timeout=5000ms, and avoiding memory spikes under concurrent MCP reads.',
    suggested_path: 'engineering/backend',
    confidence: 0.78,
    top_candidates: [
      { tree_path: 'engineering/backend', label: 'Backend & Systems', probability: 0.78 },
      { tree_path: 'engineering/infra', label: 'Infrastructure & VPS', probability: 0.16 },
      { tree_path: 'skills/engineering', label: 'Engineering SOPs', probability: 0.06 },
    ],
    sensitive_prob: 0.03,
    public_prob: 0.88,
    maturity_score: 3.6,
    status: 'PENDING',
    created_at: ago(22),
  },
  {
    id: 102,
    note_id: '019b8f2a-9999-7a2e-9b10-000000000102',
    slug: 'broker-api-settlement-checklist',
    title: 'Broker API Settlement & Tax Withholding Notes',
    rel_path: '00-Inbox/broker-api-settlement-checklist.md',
    excerpt: 'Draft notes on dividend withholding tax and account settlement timing. Contains account prefix reference.',
    suggested_path: 'markets/strategies',
    confidence: 0.67,
    top_candidates: [
      { tree_path: 'markets/strategies', label: 'Trading Strategies & Risk', probability: 0.67 },
      { tree_path: 'work-life/personal', label: 'Personal', probability: 0.24 },
      { tree_path: 'markets/stockpick-daily', label: 'Daily Stockpicks', probability: 0.09 },
    ],
    sensitive_prob: 0.44,
    public_prob: 0.05,
    maturity_score: 2.1,
    status: 'PENDING',
    created_at: ago(58),
  },
];

export const DEMO_PROPOSALS: StagedProposal[] = [
  {
    id: '019b8f2a-8888-7a2e-9b10-000000000201',
    agent_id: 'hermes',
    target_note_id: DEMO_NOTES[0].id,
    target_slug: DEMO_NOTES[0].slug,
    target_title: DEMO_NOTES[0].title,
    target_path: DEMO_NOTES[0].rel_path,
    base_sha256: DEMO_NOTES[0].content_sha256,
    rationale: 'Add observed p99 WebSocket delta latency benchmark from VPS health check run #412.',
    status: 'OPEN',
    created_at: ago(19),
    unified_diff: `--- a/30-Knowledge/Dev/tailscale-wireguard-mesh-architecture.md
+++ b/30-Knowledge/Dev/tailscale-wireguard-mesh-architecture.md
@@ -18,3 +18,5 @@
 ## Sync Latency Budget
 
 Expected round-trip convergence satisfies $T_{\\text{sync}} = T_{\\text{ws}} + T_{\\text{sha256}} < 50\\text{ ms}$ on local fiber.
+- Measured 2026-12-06 (Singapore VPS -> Jakarta Mac): p50 = 19 ms, p99 = 38 ms.
+- Idle RSS of \`braind\` measured at 17.4 MB under 4 active Tailnet peers.`,
  },
];

export const DEMO_CONFLICTS: ConflictFork[] = [
  {
    id: 1,
    note_id: DEMO_NOTES[1].id,
    slug: DEMO_NOTES[1].slug,
    title: DEMO_NOTES[1].title,
    original_path: DEMO_NOTES[1].rel_path,
    fork_path: '_system/_conflicts/single-process-rust-braind-design.20261206T1310Z.ios-obsidian.conflict.md',
    losing_actor: 'human:ios-obsidian',
    created_at: ago(41),
    main_content: `## Why 1 OS Process\n\nEliminating CouchDB's Erlang VM recovers ~200 MB of idle VPS memory while keeping [[Tailscale WireGuard Mesh Architecture]] sub-50ms.\n\n## Hybrid RRF Scoring\n\nReciprocal Rank Fusion blends FTS5 BM25 and cosine similarity.`,
    fork_content: `## Why 1 OS Process\n\nEliminating CouchDB + Caddy recovers ~220 MB of idle VPS memory (measured on 1GB droplet) while keeping [[Tailscale WireGuard Mesh Architecture]] sub-50ms.\n\n- Added systemd MemoryMax=64M guardrail.\n\n## Hybrid RRF Scoring\n\nReciprocal Rank Fusion blends FTS5 BM25 and cosine similarity.`,
  },
];

export const DEMO_COMMITS: GitCommitEntry[] = [
  {
    sha: '8f4c12a9e03b21c44d8f2018a112233445566778',
    short_sha: '8f4c12a',
    author: 'agent(hermes)',
    message: 'agent(hermes): log session memory compaction benchmarks',
    timestamp: ago(12),
    files_changed: 1,
  },
  {
    sha: '3b91e04c7a1299f1882a1004567890abcdef1234',
    short_sha: '3b91e04',
    author: 'jev',
    message: 'jev: file tailscale-wireguard-mesh -> engineering/infra (conf=0.96)',
    timestamp: ago(45),
    files_changed: 2,
  },
  {
    sha: '1d2e3f4a5b6c7d8e9f00112233445566778899aa',
    short_sha: '1d2e3f4',
    author: 'human(mac)',
    message: 'human: tighten CPNS TWK UUD 1945 study summary',
    timestamp: ago(240),
    files_changed: 1,
  },
];

export const DEMO_ACTIVITY: StudioActivityResponse = {
  audit_log: [
    {
      id: 501,
      agent_id: 'hermes',
      action: 'propose',
      target_path: '30-Knowledge/Dev/tailscale-wireguard-mesh-architecture.md',
      created_at: ago(19),
    },
    {
      id: 502,
      agent_id: 'stockpick-bot',
      action: 'write',
      target_path: '40-Agents/Stockpick-Daily/idx-banking-momentum-2026-12-06.md',
      created_at: ago(32),
    },
    {
      id: 503,
      agent_id: 'claude-code',
      action: 'search',
      target_path: 'engineering/backend',
      created_at: ago(54),
    },
  ],
  commits: DEMO_COMMITS,
  counts: {
    inbox: 2,
    triage_pending: DEMO_TRIAGE.length,
    proposals_open: DEMO_PROPOSALS.length,
    conflicts_open: DEMO_CONFLICTS.length,
  },
};

export function demoSearch(query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return DEMO_NOTES.filter(
    (n) =>
      n.title.toLowerCase().includes(q) ||
      (n.excerpt || '').toLowerCase().includes(q) ||
      n.tags.some((t) => t.toLowerCase().includes(q)) ||
      (n.tree_path || '').toLowerCase().includes(q),
  ).map((n, idx) => ({
    id: n.id,
    slug: n.slug,
    title: n.title,
    rel_path: n.rel_path,
    tree_path: n.tree_path,
    security_zone: n.security_zone,
    note_type: n.note_type,
    maturity: n.maturity,
    author_type: n.author_type,
    snippet: n.excerpt || n.rel_path,
    score: Number((0.96 - idx * 0.08).toFixed(2)),
    tags: n.tags,
    match_type: 'hybrid',
  }));
}

export function demoAuthState(isOwner: boolean): AuthSession {
  return isOwner
    ? { authenticated: true, is_owner: true, email: 'owner@living-brain.local', auth_method: 'dev_token' }
    : { authenticated: false, is_owner: false };
}

export function demoNoteSummaries(isOwner: boolean): NoteSummary[] {
  return DEMO_NOTES.filter((n) => isOwner || n.security_zone === 'public');
}
