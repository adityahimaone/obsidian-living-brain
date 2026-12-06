import React, { useMemo, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { Link, useRouter } from '@/lib/router';
import { colorForDomain } from '@/lib/format';
import type { KnowledgeTreeNode } from '@/types/brain';
import {
  IconAlert,
  IconBot,
  IconCanvas,
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconGlobe,
  IconGraph,
  IconHome,
  IconKey,
  IconLock,
  IconMoon,
  IconSearch,
  IconSidebar,
  IconSpark,
  IconSun,
  IconTree,
  IconX,
} from './Icons';

function maturityColor(score: number | null): string {
  if (score == null) return 'var(--border-strong)';
  if (score >= 4.2) return '#15803d';
  if (score >= 3.0) return '#2563eb';
  if (score >= 2.0) return '#d97706';
  return '#a8a29e';
}

function filterTreeNodes(
  nodes: KnowledgeTreeNode[],
  query: string,
  zoneFilter: 'all' | 'public' | 'private',
): KnowledgeTreeNode[] {
  const q = query.trim().toLowerCase();
  const visit = (node: KnowledgeTreeNode): KnowledgeTreeNode | null => {
    const labelMatch = !q || node.label.toLowerCase().includes(q) || node.id.toLowerCase().includes(q);
    const matchedNotes = node.notes.filter((n) => {
      if (zoneFilter !== 'all' && n.security_zone !== zoneFilter) return false;
      if (!q) return true;
      return labelMatch || n.title.toLowerCase().includes(q) || n.slug.toLowerCase().includes(q);
    });
    const matchedChildren = node.children.map(visit).filter(Boolean) as KnowledgeTreeNode[];
    const totalCount = matchedNotes.length + matchedChildren.reduce((s, c) => s + c.note_count, 0);
    if (zoneFilter !== 'all' && totalCount === 0) return null;
    if (q && !labelMatch && totalCount === 0) return null;
    return {
      ...node,
      notes: matchedNotes,
      children: matchedChildren,
      note_count: zoneFilter === 'all' && !q ? node.note_count : totalCount,
    };
  };
  return nodes.map(visit).filter(Boolean) as KnowledgeTreeNode[];
}

function SidebarTreeBranch({
  node,
  depth,
  activeSlug,
  expanded,
  onToggle,
}: {
  node: KnowledgeTreeNode;
  depth: number;
  activeSlug?: string;
  expanded: Record<string, boolean>;
  onToggle: (id: string) => void;
}) {
  const isOpen = expanded[node.id] ?? depth === 0;
  const dotColor = colorForDomain(node.id, node.color);
  const hasInside = node.children.length > 0 || node.notes.length > 0;

  return (
    <div>
      <button
        type="button"
        className="tree-row"
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => onToggle(node.id)}
        aria-expanded={isOpen}
      >
        <span style={{ display: 'inline-flex', width: 14, color: 'var(--ink-3)' }}>
          {hasInside ? isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} /> : null}
        </span>
        <span className="domain-dot" style={{ background: dotColor }} />
        <span className="tree-label" title={node.description || node.label}>
          {node.label}
        </span>
        {node.avg_maturity != null && (
          <span
            className="maturity-pip"
            title={`Avg maturity ${node.avg_maturity.toFixed(1)}/5`}
            style={{ background: maturityColor(node.avg_maturity) }}
          />
        )}
        <span className="tree-count tabular">{node.note_count}</span>
      </button>

      {isOpen && (
        <div>
          {node.children.map((child) => (
            <SidebarTreeBranch
              key={child.id}
              node={child}
              depth={depth + 1}
              activeSlug={activeSlug}
              expanded={expanded}
              onToggle={onToggle}
            />
          ))}
          {node.notes.map((n) => (
            <Link
              key={`${node.id}-${n.id}`}
              to={`/n/${encodeURIComponent(n.slug)}`}
              className={`tree-note-link ${activeSlug === n.slug ? 'active' : ''}`}
              style={{ paddingLeft: `${28 + depth * 14}px` }}
            >
              <IconFile size={12} />
              <span className="tree-label">{n.title}</span>
              {n.security_zone === 'public' ? (
                <IconGlobe size={11} />
              ) : (
                <IconLock size={11} />
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    auth,
    theme,
    toggleTheme,
    sidebarOpen,
    setSidebarOpen,
    setCmdOpen,
    setAuthModalOpen,
    sseStatus,
    tree,
    treeLoading,
    toasts,
    dismissToast,
  } = useBrain();
  const { route } = useRouter();
  const [filterText, setFilterText] = useState('');
  const [zoneFilter, setZoneFilter] = useState<'all' | 'public' | 'private'>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const activeSlug = route.name === 'note' ? route.slug : undefined;

  const filteredRoots = useMemo(() => {
    if (!tree) return [];
    return filterTreeNodes(tree.roots, filterText, auth.is_owner ? zoneFilter : 'all');
  }, [tree, filterText, zoneFilter, auth.is_owner]);

  const toggleNode = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? false) }));
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            aria-label="Toggle Knowledge Tree sidebar"
            title="Toggle Knowledge Tree"
            onClick={() => setSidebarOpen((o) => !o)}
          >
            <IconSidebar size={16} />
          </button>

          <Link to="/" className="brand-mark">
            <span className="brand-glyph">B</span>
            <span>Living Brain</span>
          </Link>

          <nav className="topbar-nav" aria-label="Primary navigation">
            <Link to="/" className={`nav-pill ${route.name === 'home' ? 'active' : ''}`}>
              <IconHome size={14} />
              <span>{auth.is_owner ? 'Dashboard' : 'Garden'}</span>
            </Link>
            <Link to="/tree" className={`nav-pill ${route.name === 'tree' ? 'active' : ''}`}>
              <IconTree size={14} />
              <span>Tree</span>
            </Link>
            <Link to="/graph" className={`nav-pill ${route.name === 'graph' ? 'active' : ''}`}>
              <IconGraph size={14} />
              <span>Graph</span>
            </Link>
            <Link
              to="/canvas/knowledge-tree"
              className={`nav-pill ${route.name === 'canvas' ? 'active' : ''}`}
            >
              <IconCanvas size={14} />
              <span>Canvas</span>
            </Link>
            {auth.is_owner && (
              <>
                <Link
                  to="/studio/triage"
                  className={`nav-pill ${route.name === 'studio-triage' ? 'active' : ''}`}
                >
                  <IconSpark size={14} />
                  <span>Triage</span>
                </Link>
                <Link
                  to="/studio/agents"
                  className={`nav-pill ${route.name === 'studio-agents' ? 'active' : ''}`}
                >
                  <IconBot size={14} />
                  <span>Agents</span>
                </Link>
                <Link
                  to="/studio/conflicts"
                  className={`nav-pill ${route.name === 'studio-conflicts' ? 'active' : ''}`}
                >
                  <IconAlert size={14} />
                  <span>Conflicts</span>
                </Link>
              </>
            )}
          </nav>
        </div>

        <div className="topbar-right">
          <button
            type="button"
            className="cmd-trigger"
            onClick={() => setCmdOpen(true)}
            aria-label="Open hybrid search command palette"
          >
            <IconSearch size={14} />
            <span>Search brain...</span>
            <kbd>⌘K</kbd>
          </button>

          <div
            className="sse-pill"
            title={`Live event stream: ${sseStatus}`}
            aria-label={`Event stream status ${sseStatus}`}
          >
            <span className={`status-dot ${sseStatus}`} />
            <span>{sseStatus === 'live' ? 'SSE' : sseStatus}</span>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          >
            {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
          </button>

          <button
            type="button"
            className={`btn btn-sm ${auth.is_owner ? 'btn-accent' : ''}`}
            onClick={() => setAuthModalOpen(true)}
          >
            <IconKey size={13} />
            <span>{auth.is_owner ? 'Owner Studio' : 'Sign In'}</span>
          </button>
        </div>
      </header>

      <div className="app-body">
        <aside className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`} aria-label="Knowledge Tree">
          <div className="sidebar-header">
            <div className="sidebar-title-row">
              <span>Knowledge Tree</span>
              <span className="tabular">{tree ? `${tree.total_notes} notes` : '—'}</span>
            </div>
            <input
              type="search"
              className="sidebar-filter-input"
              placeholder="Filter branches or notes..."
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              aria-label="Filter knowledge tree"
            />
            {auth.is_owner && (
              <div className="zone-filter-row" role="group" aria-label="Filter by security zone">
                {(['all', 'public', 'private'] as const).map((z) => (
                  <button
                    key={z}
                    type="button"
                    className={`seg-btn ${zoneFilter === z ? 'active' : ''}`}
                    onClick={() => setZoneFilter(z)}
                  >
                    {z[0].toUpperCase() + z.slice(1)}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="sidebar-scroll">
            {treeLoading && !tree ? (
              <div style={{ padding: '14px 10px', color: 'var(--ink-3)', fontSize: 12.5 }}>
                Loading tree hierarchy...
              </div>
            ) : filteredRoots.length === 0 ? (
              <div style={{ padding: '14px 10px', color: 'var(--ink-3)', fontSize: 12.5 }}>
                No matching branches.
              </div>
            ) : (
              filteredRoots.map((root) => (
                <SidebarTreeBranch
                  key={root.id}
                  node={root}
                  depth={0}
                  activeSlug={activeSlug}
                  expanded={expanded}
                  onToggle={toggleNode}
                />
              ))
            )}

            <div className="sidebar-section-label">Spatial Views</div>
            <Link to="/tree" className={`tree-row ${route.name === 'tree' ? 'active' : ''}`}>
              <IconTree size={14} />
              <span className="tree-label">Interactive D3 Tree</span>
            </Link>
            <Link to="/graph" className={`tree-row ${route.name === 'graph' ? 'active' : ''}`}>
              <IconGraph size={14} />
              <span className="tree-label">60 FPS Graph View</span>
            </Link>
            <Link
              to="/canvas/knowledge-tree"
              className={`tree-row ${route.name === 'canvas' ? 'active' : ''}`}
            >
              <IconCanvas size={14} />
              <span className="tree-label">Knowledge Tree.canvas</span>
            </Link>

            {auth.is_owner && (
              <>
                <div className="sidebar-section-label">Owner Studio</div>
                <Link
                  to="/studio/triage"
                  className={`tree-row ${route.name === 'studio-triage' ? 'active' : ''}`}
                >
                  <IconSpark size={14} />
                  <span className="tree-label">Jev Triage Console</span>
                </Link>
                <Link
                  to="/studio/agents"
                  className={`tree-row ${route.name === 'studio-agents' ? 'active' : ''}`}
                >
                  <IconBot size={14} />
                  <span className="tree-label">Agent Memory &amp; Git</span>
                </Link>
                <Link
                  to="/studio/conflicts"
                  className={`tree-row ${route.name === 'studio-conflicts' ? 'active' : ''}`}
                >
                  <IconAlert size={14} />
                  <span className="tree-label">Conflict Forks</span>
                </Link>
              </>
            )}
          </div>
        </aside>

        <main className="main-content">{children}</main>
      </div>

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind}`}>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600 }}>{t.title}</div>
                {t.detail && (
                  <div style={{ color: 'var(--ink-2)', fontSize: 12, marginTop: 2 }}>{t.detail}</div>
                )}
              </div>
              <button
                type="button"
                className="icon-btn"
                style={{ height: 22, minWidth: 22 }}
                onClick={() => dismissToast(t.id)}
                aria-label="Dismiss notification"
              >
                <IconX size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
