import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { Link, useRouter } from '@/lib/router';
import { colorForDomain } from '@/lib/format';
import type { FolderFileItem, FolderNode, KnowledgeTreeNode, TreeNoteItem } from '@/types/brain';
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
  UiTabs,
  UiTabsList,
  UiTabsTab,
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
  IconFolder,
  IconFolderOpen,
  IconGlobe,
  IconGraph,
  IconHome,
  IconInbox,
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

const BRANCH_PAGE_SIZE = 100;

function maturityColor(score: number | null): string {
  if (score == null) return 'var(--border-strong)';
  if (score >= 4.2) return '#15803d';
  if (score >= 3.0) return '#2563eb';
  if (score >= 2.0) return '#d97706';
  return '#a8a29e';
}

function matchesTreeNote(n: TreeNoteItem, q: string): boolean {
  return (
    n.title.toLowerCase().includes(q) ||
    n.slug.toLowerCase().includes(q) ||
    (n.rel_path ? n.rel_path.toLowerCase().includes(q) : false)
  );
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
      return labelMatch || matchesTreeNote(n, q);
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

function matchesFolderFile(f: FolderFileItem, q: string): boolean {
  return (
    f.title.toLowerCase().includes(q) ||
    f.name.toLowerCase().includes(q) ||
    f.slug.toLowerCase().includes(q) ||
    f.rel_path.toLowerCase().includes(q)
  );
}

function filterFolderNodes(
  folders: FolderNode[],
  query: string,
  zoneFilter: 'all' | 'public' | 'private',
): FolderNode[] {
  const q = query.trim().toLowerCase();
  const visit = (node: FolderNode): FolderNode | null => {
    const folderMatch =
      !q || node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
    const matchedFiles = node.files.filter((f) => {
      if (zoneFilter !== 'all' && f.security_zone !== zoneFilter) return false;
      if (!q) return true;
      return folderMatch || matchesFolderFile(f, q);
    });
    const matchedSubfolders = node.folders.map(visit).filter(Boolean) as FolderNode[];
    const totalFiles =
      matchedFiles.length + matchedSubfolders.reduce((sum, child) => sum + child.file_count, 0);
    const totalNotes =
      matchedFiles.filter((f) => f.kind === 'note').length +
      matchedSubfolders.reduce((sum, child) => sum + child.note_count, 0);
    if (zoneFilter !== 'all' && totalFiles === 0) return null;
    if (q && !folderMatch && totalFiles === 0) return null;
    return {
      ...node,
      folders: matchedSubfolders,
      files: matchedFiles,
      note_count: zoneFilter === 'all' && !q ? node.note_count : totalNotes,
      file_count: zoneFilter === 'all' && !q ? node.file_count : totalFiles,
    };
  };
  return folders.map(visit).filter(Boolean) as FolderNode[];
}

function SidebarTreeBranch({
  node,
  depth,
  activeSlug,
  expanded,
  isFiltering,
  pageLimits,
  onToggle,
  onShowMore,
}: {
  node: KnowledgeTreeNode;
  depth: number;
  activeSlug?: string;
  expanded: Record<string, boolean>;
  isFiltering: boolean;
  pageLimits: Record<string, number>;
  onToggle: (id: string, currentlyOpen: boolean) => void;
  onShowMore: (id: string, total: number) => void;
}) {
  const isOpen = isFiltering ? true : (expanded[node.id] ?? depth === 0);
  const dotColor = colorForDomain(node.id, node.color);
  const hasInside = node.children.length > 0 || node.notes.length > 0;
  const limit = pageLimits[node.id] ?? BRANCH_PAGE_SIZE;
  const visibleNotes = isOpen ? node.notes.slice(0, limit) : [];
  const remaining = Math.max(0, node.notes.length - visibleNotes.length);

  return (
    <UiCollapsible open={isOpen} onOpenChange={() => onToggle(node.id, isOpen)}>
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
        {isOpen && (
          <>
            {node.children.map((child) => (
              <SidebarTreeBranch
                key={child.id}
                node={child}
                depth={depth + 1}
                activeSlug={activeSlug}
                expanded={expanded}
                isFiltering={isFiltering}
                pageLimits={pageLimits}
                onToggle={onToggle}
                onShowMore={onShowMore}
              />
            ))}
            {visibleNotes.map((n) => (
              <Link
                key={`${node.id}-${n.id || n.slug}`}
                to={`/n/${encodeURIComponent(n.slug)}`}
                className={`tree-note-link ${activeSlug === n.slug ? 'active' : ''}`}
                style={{ paddingLeft: `${28 + depth * 14}px` }}
                title={n.rel_path || n.title}
              >
                <IconFile size={12} />
                <span className="tree-label">{n.title}</span>
                {n.security_zone === 'public' ? <IconGlobe size={11} /> : <IconLock size={11} />}
              </Link>
            ))}
            {remaining > 0 && (
              <div className="tree-show-more-row" style={{ paddingLeft: `${28 + depth * 14}px` }}>
                <button
                  type="button"
                  className="tree-show-more-btn mono tabular"
                  onClick={() => onShowMore(node.id, node.notes.length)}
                >
                  Show {Math.min(BRANCH_PAGE_SIZE, remaining)} more ({remaining} left)
                </button>
              </div>
            )}
          </>
        )}
      </UiCollapsiblePanel>
    </UiCollapsible>
  );
}

function SidebarFolderFileLink({
  file,
  paddingLeft,
  activeSlug,
  activeCanvasSlug,
}: {
  file: FolderFileItem;
  paddingLeft: number;
  activeSlug?: string;
  activeCanvasSlug?: string;
}) {
  const isCanvas = file.kind === 'canvas';
  const to = isCanvas
    ? `/canvas/${encodeURIComponent(file.slug)}`
    : `/n/${encodeURIComponent(file.slug)}`;
  const isActive = isCanvas ? activeCanvasSlug === file.slug : activeSlug === file.slug;
  const displayLabel = isCanvas ? file.name : file.title || file.name.replace(/\.md$/i, '');

  return (
    <Link
      to={to}
      className={`tree-note-link ${isActive ? 'active' : ''}`}
      style={{ paddingLeft: `${paddingLeft}px` }}
      title={file.rel_path || file.name}
    >
      {isCanvas ? <IconCanvas size={12} /> : <IconFile size={12} />}
      <span className="tree-label">{displayLabel}</span>
      {isCanvas ? (
        <span className="folder-file-ext mono">canvas</span>
      ) : file.security_zone === 'public' ? (
        <IconGlobe size={11} />
      ) : (
        <IconLock size={11} />
      )}
    </Link>
  );
}

function SidebarFolderBranch({
  node,
  depth,
  activeSlug,
  activeCanvasSlug,
  expanded,
  isFiltering,
  pageLimits,
  onToggle,
  onShowMore,
}: {
  node: FolderNode;
  depth: number;
  activeSlug?: string;
  activeCanvasSlug?: string;
  expanded: Record<string, boolean>;
  isFiltering: boolean;
  pageLimits: Record<string, number>;
  onToggle: (path: string, currentlyOpen: boolean) => void;
  onShowMore: (path: string, total: number) => void;
}) {
  const isOpen = isFiltering ? true : (expanded[node.path] ?? false);
  const hasInside = node.folders.length > 0 || node.files.length > 0;
  const limit = pageLimits[node.path] ?? BRANCH_PAGE_SIZE;
  const visibleFiles = isOpen ? node.files.slice(0, limit) : [];
  const remaining = Math.max(0, node.files.length - visibleFiles.length);

  return (
    <UiCollapsible open={isOpen} onOpenChange={() => onToggle(node.path, isOpen)}>
      <UiCollapsibleTrigger
        className="tree-row"
        style={{ paddingLeft: `${8 + depth * 14}px` }}
      >
        <span style={{ display: 'inline-flex', width: 14, color: 'var(--ink-3)', flexShrink: 0 }}>
          {hasInside ? (isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />) : null}
        </span>
        <span className="folder-icon" aria-hidden="true">
          {isOpen ? <IconFolderOpen size={13} /> : <IconFolder size={13} />}
        </span>
        <span className="tree-label" title={node.path}>
          {node.name}
        </span>
        <span className="tree-count tabular">{node.file_count}</span>
      </UiCollapsibleTrigger>

      <UiCollapsiblePanel>
        {isOpen && (
          <>
            {node.folders.map((sub) => (
              <SidebarFolderBranch
                key={sub.path}
                node={sub}
                depth={depth + 1}
                activeSlug={activeSlug}
                activeCanvasSlug={activeCanvasSlug}
                expanded={expanded}
                isFiltering={isFiltering}
                pageLimits={pageLimits}
                onToggle={onToggle}
                onShowMore={onShowMore}
              />
            ))}
            {visibleFiles.map((file) => (
              <SidebarFolderFileLink
                key={`${node.path}-${file.kind}-${file.id || file.slug}-${file.rel_path}`}
                file={file}
                paddingLeft={28 + depth * 14}
                activeSlug={activeSlug}
                activeCanvasSlug={activeCanvasSlug}
              />
            ))}
            {remaining > 0 && (
              <div className="tree-show-more-row" style={{ paddingLeft: `${28 + depth * 14}px` }}>
                <button
                  type="button"
                  className="tree-show-more-btn mono tabular"
                  onClick={() => onShowMore(node.path, node.files.length)}
                >
                  Show {Math.min(BRANCH_PAGE_SIZE, remaining)} more ({remaining} left)
                </button>
              </div>
            )}
          </>
        )}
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
    folders,
    foldersLoading,
    toasts,
    pushToast,
    dismissToast,
    bumpDataVersion,
  } = useBrain();
  const { route } = useRouter();
  const [explorerMode, setExplorerMode] = useState<'tree' | 'folders'>('tree');
  const [filterText, setFilterText] = useState('');
  const deferredFilter = useDeferredValue(filterText);
  const [zoneFilter, setZoneFilter] = useState<'all' | 'public' | 'private'>('all');
  const [expandedTree, setExpandedTree] = useState<Record<string, boolean>>({});
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [treePageLimits, setTreePageLimits] = useState<Record<string, number>>({});
  const [folderPageLimits, setFolderPageLimits] = useState<Record<string, number>>({});
  const [enrollingBanner, setEnrollingBanner] = useState(false);

  const activeSlug = route.name === 'note' ? route.slug : undefined;
  const activeCanvasSlug = route.name === 'canvas' ? route.slug : undefined;
  const effectiveZone = auth.is_owner ? zoneFilter : 'all';
  const isFiltering = deferredFilter.trim().length > 0;

  useEffect(() => {
    setTreePageLimits({});
    setFolderPageLimits({});
  }, [deferredFilter, effectiveZone]);

  // Separate canonical taxonomy branches from unclassified notes so we never double-render
  // and always surface unclassified notes in an expandable Inbox / Unclassified section.
  const { filteredRoots, filteredUnclassified } = useMemo(() => {
    if (!tree) {
      return { filteredRoots: [] as KnowledgeTreeNode[], filteredUnclassified: [] as TreeNoteItem[] };
    }
    const taxonomyRoots: KnowledgeTreeNode[] = [];
    const unclassifiedMap = new Map<string, TreeNoteItem>();

    for (const root of tree.roots) {
      if (root.id === 'unclassified') {
        for (const n of root.notes) {
          unclassifiedMap.set(n.id || n.slug, n);
        }
      } else {
        taxonomyRoots.push(root);
      }
    }
    for (const n of tree.unclassified_notes ?? []) {
      const key = n.id || n.slug;
      if (!unclassifiedMap.has(key)) {
        unclassifiedMap.set(key, n);
      }
    }

    const roots = filterTreeNodes(taxonomyRoots, deferredFilter, effectiveZone);
    const q = deferredFilter.trim().toLowerCase();
    const labelMatch = !q || 'inbox / unclassified'.includes(q) || 'vault / other'.includes(q);
    const unclassified = Array.from(unclassifiedMap.values()).filter((n) => {
      if (effectiveZone !== 'all' && n.security_zone !== effectiveZone) return false;
      if (!q) return true;
      return labelMatch || matchesTreeNote(n, q);
    });

    return { filteredRoots: roots, filteredUnclassified: unclassified };
  }, [tree, deferredFilter, effectiveZone]);

  const { filteredFolderTree, filteredRootFiles } = useMemo(() => {
    if (!folders) {
      return { filteredFolderTree: [] as FolderNode[], filteredRootFiles: [] as FolderFileItem[] };
    }
    const nextFolders = filterFolderNodes(folders.folders, deferredFilter, effectiveZone);
    const q = deferredFilter.trim().toLowerCase();
    const nextRootFiles = folders.root_files.filter((f) => {
      if (effectiveZone !== 'all' && f.security_zone !== effectiveZone) return false;
      if (!q) return true;
      return matchesFolderFile(f, q);
    });
    return { filteredFolderTree: nextFolders, filteredRootFiles: nextRootFiles };
  }, [folders, deferredFilter, effectiveZone]);

  const treeFilteredCount = useMemo(
    () =>
      filteredRoots.reduce((sum, r) => sum + r.note_count, 0) + filteredUnclassified.length,
    [filteredRoots, filteredUnclassified],
  );

  const foldersFilteredCount = useMemo(
    () =>
      filteredFolderTree.reduce((sum, f) => sum + f.file_count, 0) + filteredRootFiles.length,
    [filteredFolderTree, filteredRootFiles],
  );

  const toggleTreeNode = (id: string, currentlyOpen: boolean) => {
    setExpandedTree((prev) => ({ ...prev, [id]: !currentlyOpen }));
  };

  const toggleFolderNode = (path: string, currentlyOpen: boolean) => {
    setExpandedFolders((prev) => ({ ...prev, [path]: !currentlyOpen }));
  };

  const showMoreTreeNotes = (id: string, total: number) => {
    setTreePageLimits((prev) => ({
      ...prev,
      [id]: Math.min(total, (prev[id] ?? BRANCH_PAGE_SIZE) + BRANCH_PAGE_SIZE),
    }));
  };

  const showMoreFolderFiles = (path: string, total: number) => {
    setFolderPageLimits((prev) => ({
      ...prev,
      [path]: Math.min(total, (prev[path] ?? BRANCH_PAGE_SIZE) + BRANCH_PAGE_SIZE),
    }));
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

  const isUnclassifiedOpen = isFiltering ? true : (expandedTree.__unclassified ?? false);
  const unclassifiedLimit = treePageLimits.__unclassified ?? BRANCH_PAGE_SIZE;
  const visibleUnclassified = isUnclassifiedOpen
    ? filteredUnclassified.slice(0, unclassifiedLimit)
    : [];
  const remainingUnclassified = Math.max(
    0,
    filteredUnclassified.length - visibleUnclassified.length,
  );

  const rootFilesLimit = folderPageLimits.__root_files ?? BRANCH_PAGE_SIZE;
  const visibleRootFiles = filteredRootFiles.slice(0, rootFilesLimit);
  const remainingRootFiles = Math.max(0, filteredRootFiles.length - visibleRootFiles.length);

  const headerCountLabel =
    explorerMode === 'tree'
      ? tree
        ? isFiltering || effectiveZone !== 'all'
          ? `${treeFilteredCount.toLocaleString()} / ${tree.total_notes.toLocaleString()} notes`
          : `${tree.total_notes.toLocaleString()} notes`
        : '—'
      : folders
        ? isFiltering || effectiveZone !== 'all'
          ? `${foldersFilteredCount.toLocaleString()} / ${folders.total_files.toLocaleString()} files`
          : `${folders.total_files.toLocaleString()} files`
        : tree
          ? `${tree.total_notes.toLocaleString()} notes`
          : '—';

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <UiTooltip label="Toggle Vault Explorer sidebar">
            <UiButton
              size="icon"
              aria-label="Toggle Vault Explorer sidebar"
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
        <aside
          className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`}
          aria-label={explorerMode === 'tree' ? 'Knowledge Tree' : 'Vault Folders'}
        >
          <div className="sidebar-header">
            <div className="sidebar-title-row">
              <span>{explorerMode === 'tree' ? 'Knowledge Tree' : 'Vault Folders'}</span>
              <span className="tabular">{headerCountLabel}</span>
            </div>

            <UiTabs
              value={explorerMode}
              onValueChange={(val) => {
                if (val === 'tree' || val === 'folders') {
                  setExplorerMode(val);
                }
              }}
              className="sidebar-mode-tabs"
            >
              <UiTabsList compact className="sidebar-mode-list" aria-label="Explorer view">
                <UiTabsTab value="tree" className="sidebar-mode-tab" data-sidebar-tab="tree">
                  <IconTree size={12} />
                  <span>Tree</span>
                </UiTabsTab>
                <UiTabsTab value="folders" className="sidebar-mode-tab" data-sidebar-tab="folders">
                  <IconFolder size={12} />
                  <span>Folders</span>
                </UiTabsTab>
              </UiTabsList>
            </UiTabs>

            <div className="sidebar-filter-wrap">
              <input
                type="search"
                className="sidebar-filter-input"
                placeholder="Filter branches or notes..."
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                aria-label="Filter branches, folders or notes"
              />
              {filterText.length > 0 && (
                <button
                  type="button"
                  className="sidebar-filter-clear"
                  onClick={() => setFilterText('')}
                  aria-label="Clear filter"
                >
                  <IconX size={11} />
                </button>
              )}
            </div>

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
            {explorerMode === 'tree' ? (
              treeLoading && !tree ? (
                <div style={{ padding: '12px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <DitherSkeleton height={12} width="78%" />
                  <DitherSkeleton height={12} width="64%" />
                  <DitherSkeleton height={12} width="86%" />
                </div>
              ) : filteredRoots.length === 0 && filteredUnclassified.length === 0 ? (
                <div style={{ padding: '14px 10px', color: 'var(--ink-3)', fontSize: 12.5 }}>
                  No matching branches or notes.
                </div>
              ) : (
                <>
                  {filteredRoots.map((root) => (
                    <SidebarTreeBranch
                      key={root.id}
                      node={root}
                      depth={0}
                      activeSlug={activeSlug}
                      expanded={expandedTree}
                      isFiltering={isFiltering}
                      pageLimits={treePageLimits}
                      onToggle={toggleTreeNode}
                      onShowMore={showMoreTreeNotes}
                    />
                  ))}

                  {filteredUnclassified.length > 0 && (
                    <div className="tree-unclassified-section">
                      <UiCollapsible
                        open={isUnclassifiedOpen}
                        onOpenChange={() => toggleTreeNode('__unclassified', isUnclassifiedOpen)}
                      >
                        <UiCollapsibleTrigger
                          className="tree-row"
                          style={{ paddingLeft: '8px' }}
                        >
                          <span style={{ display: 'inline-flex', width: 14, color: 'var(--ink-3)', flexShrink: 0 }}>
                            {isUnclassifiedOpen ? (
                              <IconChevronDown size={12} />
                            ) : (
                              <IconChevronRight size={12} />
                            )}
                          </span>
                          <span className="folder-icon" aria-hidden="true">
                            <IconInbox size={13} />
                          </span>
                          <span className="tree-label">Inbox / Unclassified</span>
                          <span className="tree-count tabular">{filteredUnclassified.length}</span>
                        </UiCollapsibleTrigger>

                        <UiCollapsiblePanel>
                          {isUnclassifiedOpen && (
                            <>
                              {visibleUnclassified.map((n) => (
                                <Link
                                  key={`unclassified-${n.id || n.slug}`}
                                  to={`/n/${encodeURIComponent(n.slug)}`}
                                  className={`tree-note-link ${activeSlug === n.slug ? 'active' : ''}`}
                                  style={{ paddingLeft: '28px' }}
                                  title={n.rel_path || n.title}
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
                              {remainingUnclassified > 0 && (
                                <div className="tree-show-more-row" style={{ paddingLeft: '28px' }}>
                                  <button
                                    type="button"
                                    className="tree-show-more-btn mono tabular"
                                    onClick={() =>
                                      showMoreTreeNotes(
                                        '__unclassified',
                                        filteredUnclassified.length,
                                      )
                                    }
                                  >
                                    Show {Math.min(BRANCH_PAGE_SIZE, remainingUnclassified)} more (
                                    {remainingUnclassified} left)
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </UiCollapsiblePanel>
                      </UiCollapsible>
                    </div>
                  )}
                </>
              )
            ) : foldersLoading && !folders ? (
              <div style={{ padding: '12px 10px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <DitherSkeleton height={12} width="72%" />
                <DitherSkeleton height={12} width="84%" />
                <DitherSkeleton height={12} width="60%" />
              </div>
            ) : filteredFolderTree.length === 0 && filteredRootFiles.length === 0 ? (
              <div style={{ padding: '14px 10px', color: 'var(--ink-3)', fontSize: 12.5 }}>
                No matching folders or files.
              </div>
            ) : (
              <div className="folder-explorer-list" data-explorer="folders">
                {filteredFolderTree.map((folder) => (
                  <SidebarFolderBranch
                    key={folder.path}
                    node={folder}
                    depth={0}
                    activeSlug={activeSlug}
                    activeCanvasSlug={activeCanvasSlug}
                    expanded={expandedFolders}
                    isFiltering={isFiltering}
                    pageLimits={folderPageLimits}
                    onToggle={toggleFolderNode}
                    onShowMore={showMoreFolderFiles}
                  />
                ))}
                {visibleRootFiles.map((file) => (
                  <SidebarFolderFileLink
                    key={`root-${file.kind}-${file.id || file.slug}-${file.rel_path}`}
                    file={file}
                    paddingLeft={14}
                    activeSlug={activeSlug}
                    activeCanvasSlug={activeCanvasSlug}
                  />
                ))}
                {remainingRootFiles > 0 && (
                  <div className="tree-show-more-row" style={{ paddingLeft: '14px' }}>
                    <button
                      type="button"
                      className="tree-show-more-btn mono tabular"
                      onClick={() =>
                        showMoreFolderFiles('__root_files', filteredRootFiles.length)
                      }
                    >
                      Show {Math.min(BRANCH_PAGE_SIZE, remainingRootFiles)} more (
                      {remainingRootFiles} left)
                    </button>
                  </div>
                )}
              </div>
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
