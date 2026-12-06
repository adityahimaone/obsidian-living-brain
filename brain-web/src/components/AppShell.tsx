import React, { useMemo, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { Link, useRouter } from '@/lib/router';
import { colorForDomain } from '@/lib/format';
import type { KnowledgeTreeNode } from '@/types/brain';
import { SidebarDeviceWidget } from '@/components/DeviceSyncPanel';
import { DitherSkeleton } from '@/components/DitherSurface';
import {
  UiButton,
  UiCollapsible,
  UiCollapsiblePanel,
  UiCollapsibleTrigger,
  UiPopover,
  UiPopoverClose,
  UiPopoverContent,
  UiPopoverTrigger,
  UiTooltip,
} from '@/components/ui';
import {
  IconAlert,
  IconBot,
  IconCanvas,
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFingerprint,
  IconGlobe,
  IconGraph,
  IconHome,
  IconKey,
  IconLoader,
  IconLock,
  IconLogOut,
  IconMoon,
  IconSearch,
  IconShield,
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
    <UiCollapsible open={isOpen} onOpenChange={() => onToggle(node.id)}>
      <UiCollapsibleTrigger
        className="tree-row"
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        <span style={{ display: 'inline-flex', width: 14, color: 'var(--ink-3)', flexShrink: 0 }}>
          {hasInside ? (isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />) : null}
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
      </UiCollapsibleTrigger>

      <UiCollapsiblePanel>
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
            {n.security_zone === 'public' ? <IconGlobe size={11} /> : <IconLock size={11} />}
          </Link>
        ))}
      </UiCollapsiblePanel>
    </UiCollapsible>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const {
    auth,
    setAuth,
    refreshAuth,
    theme,
    toggleTheme,
    sidebarOpen,
    setSidebarOpen,
    setCmdOpen,
    setSecurityModalOpen,
    passkeyBannerDismissed,
    dismissPasskeyBanner,
    sseStatus,
    tree,
    treeLoading,
    toasts,
    pushToast,
    dismissToast,
    bumpDataVersion,
  } = useBrain();
  const { route } = useRouter();
  const [filterText, setFilterText] = useState('');
  const [zoneFilter, setZoneFilter] = useState<'all' | 'public' | 'private'>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [enrollingBanner, setEnrollingBanner] = useState(false);

  const activeSlug = route.name === 'note' ? route.slug : undefined;

  const filteredRoots = useMemo(() => {
    if (!tree) return [];
    return filterTreeNodes(tree.roots, filterText, auth.is_owner ? zoneFilter : 'all');
  }, [tree, filterText, zoneFilter, auth.is_owner]);

  const toggleNode = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? false) }));
  };

  const handleQuickEnrollPasskey = async () => {
    setEnrollingBanner(true);
    try {
      const res = await brainApi.registerPasskey();
      setAuth((prev) => ({
        ...prev,
        has_passkeys: res.passkey_count > 0,
        passkey_count: res.passkey_count,
      }));
      pushToast({
        kind: 'success',
        title: 'Biometric Passkey added',
        detail: `${res.passkey.label || 'Device passkey'} ready for 1-tap vault unlock.`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Passkey enrollment cancelled',
        detail: err instanceof Error ? err.message : 'Open Security & Passkeys to retry.',
      });
    } finally {
      setEnrollingBanner(false);
    }
  };

  const handleQuickLogout = async () => {
    try {
      await brainApi.logout();
      setAuth({
        authenticated: false,
        is_owner: false,
        has_passkeys: auth.has_passkeys,
        passkey_count: auth.passkey_count,
        password_enabled: auth.password_enabled,
      });
      bumpDataVersion();
      void refreshAuth();
      pushToast({ kind: 'info', title: 'Vault locked', detail: 'Signed out cleanly.' });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Sign-out failed',
        detail: err instanceof Error ? err.message : 'Unable to clear session.',
      });
    }
  };

  const showPasskeyPrompt =
    auth.authenticated && (auth.passkey_count ?? 0) === 0 && !passkeyBannerDismissed;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <UiTooltip label="Toggle Knowledge Tree sidebar">
            <UiButton
              size="icon"
              aria-label="Toggle Knowledge Tree sidebar"
              onClick={() => setSidebarOpen((o) => !o)}
            >
              <IconSidebar size={16} />
            </UiButton>
          </UiTooltip>

          <Link to="/" className="brand-mark">
            <span className="brand-glyph">B</span>
            <span>Living Brain</span>
          </Link>

          <nav className="topbar-nav" aria-label="Primary navigation">
            <Link to="/" className={`nav-pill ${route.name === 'home' ? 'active' : ''}`}>
              <IconHome size={14} />
              <span>Dashboard</span>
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
          <UiTooltip label="Hybrid Search & Commands" shortcut="mod+k">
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
          </UiTooltip>

          <UiTooltip label={`Live SSE stream: ${sseStatus}`}>
            <div
              className="sse-pill"
              aria-label={`Event stream status ${sseStatus}`}
              tabIndex={0}
            >
              <span className={`status-dot ${sseStatus}`} />
              <span>{sseStatus === 'live' ? 'SSE' : sseStatus}</span>
            </div>
          </UiTooltip>

          <UiTooltip label={`Switch to ${theme === 'dark' ? 'Warm Paper' : 'Obsidian Ink'}`}>
            <UiButton
              size="icon"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <IconSun size={15} /> : <IconMoon size={15} />}
            </UiButton>
          </UiTooltip>

          <UiPopover>
            <UiPopoverTrigger
              className="btn btn-sm btn-accent"
              aria-label="Owner account and security menu"
            >
              <IconShield size={13} />
              <span>Security</span>
            </UiPopoverTrigger>
            <UiPopoverContent align="end" side="bottom" className="account-popover">
              <div className="account-popover-head">
                <div className="eyebrow" style={{ marginBottom: 2 }}>
                  Owner Vault Session
                </div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                  {auth.email || 'Vault Owner'}
                </div>
                <div className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                  {auth.passkey_count ?? 0} passkey{(auth.passkey_count ?? 0) === 1 ? '' : 's'} · {auth.auth_method || 'session'}
                </div>
              </div>
              <div className="account-popover-actions">
                <UiPopoverClose
                  className="account-popover-item"
                  onClick={() => setSecurityModalOpen(true)}
                >
                  <IconFingerprint size={14} />
                  <span>Security &amp; Passkeys</span>
                </UiPopoverClose>
                <UiPopoverClose
                  className="account-popover-item is-danger"
                  onClick={() => void handleQuickLogout()}
                >
                  <IconLogOut size={14} />
                  <span>Sign Out &amp; Lock Vault</span>
                </UiPopoverClose>
              </div>
            </UiPopoverContent>
          </UiPopover>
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
              <div style={{ padding: '12px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <DitherSkeleton height={12} width="78%" />
                <DitherSkeleton height={12} width="64%" />
                <DitherSkeleton height={12} width="86%" />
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

          <SidebarDeviceWidget />
        </aside>

        <main className="main-content">
          {showPasskeyPrompt && (
            <div className="passkey-banner" role="region" aria-label="Passkey enrollment prompt">
              <div className="passkey-banner-copy">
                <IconFingerprint size={16} />
                <span>
                  <strong>Enable 1-tap biometric unlock:</strong> Register Touch ID, Face ID, or
                  Windows Hello as a passkey (your Argon2id password remains your fallback).
                </span>
              </div>
              <div className="passkey-banner-actions">
                <UiButton
                  size="sm"
                  variant="primary"
                  disabled={enrollingBanner}
                  onClick={() => void handleQuickEnrollPasskey()}
                >
                  {enrollingBanner ? <IconLoader size={12} /> : <IconKey size={12} />}
                  <span>{enrollingBanner ? 'Enrolling...' : 'Add Biometric Passkey'}</span>
                </UiButton>
                <UiButton
                  size="sm"
                  variant="ghost"
                  onClick={() => setSecurityModalOpen(true)}
                >
                  Manage
                </UiButton>
                <UiButton
                  size="icon"
                  aria-label="Dismiss passkey prompt"
                  onClick={dismissPasskeyBanner}
                  style={{ height: 24, minWidth: 24 }}
                >
                  <IconX size={12} />
                </UiButton>
              </div>
            </div>
          )}

          {children}
        </main>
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
