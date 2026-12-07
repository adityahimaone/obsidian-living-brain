import React, { useDeferredValue, useMemo, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { Link, useRouter } from '@/lib/router';
import { colorForDomain, slugify } from '@/lib/format';
import type { FolderNode, KnowledgeTreeNode } from '@/types/brain';
import { BrainLogo } from '@/components/BrainLogo';
import { SidebarDeviceWidget } from '@/components/DeviceSyncPanel';
import { DitherSkeleton } from '@/components/DitherSurface';
import { ChildNoteList, type ChildPaneSelection } from '@/components/ChildNoteList';
import {
  FolderContextMenu,
  makeFolderTarget,
  type FolderContextTarget,
} from '@/components/FolderContextMenu';
import {
  UiButton,
  UiMenu,
  UiMenuContent,
  UiMenuGroup,
  UiMenuGroupLabel,
  UiMenuItem,
  UiMenuItemIcon,
  UiMenuSeparator,
  UiMenuTrigger,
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
  IconClean,
  IconClock,
  IconColumns,
  IconFingerprint,
  IconFolder,
  IconFolderOpen,
  IconGraph,
  IconHome,
  IconInbox,
  IconKey,
  IconLoader,
  IconLogOut,
  IconMoon,
  IconPanelChild,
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

function filterTreeHierarchy(
  nodes: KnowledgeTreeNode[],
  query: string,
  zoneFilter: 'all' | 'public' | 'private',
): KnowledgeTreeNode[] {
  const q = query.trim().toLowerCase();
  const visit = (node: KnowledgeTreeNode): KnowledgeTreeNode | null => {
    const labelMatch =
      !q || node.label.toLowerCase().includes(q) || node.id.toLowerCase().includes(q);
    const matchingDirectNotes = node.notes.filter((n) => {
      if (zoneFilter !== 'all' && n.security_zone !== zoneFilter) return false;
      if (!q) return true;
      return (
        labelMatch ||
        n.title.toLowerCase().includes(q) ||
        (n.rel_path ? n.rel_path.toLowerCase().includes(q) : false)
      );
    });
    const matchedChildren = node.children.map(visit).filter(Boolean) as KnowledgeTreeNode[];
    const totalCount =
      matchingDirectNotes.length + matchedChildren.reduce((s, c) => s + c.note_count, 0);
    if (zoneFilter !== 'all' && totalCount === 0) return null;
    if (q && !labelMatch && totalCount === 0) return null;
    return {
      ...node,
      children: matchedChildren,
      note_count: zoneFilter === 'all' && !q ? node.note_count : totalCount,
    };
  };
  return nodes.map(visit).filter(Boolean) as KnowledgeTreeNode[];
}

function filterFolderHierarchy(
  folders: FolderNode[],
  query: string,
  zoneFilter: 'all' | 'public' | 'private',
): FolderNode[] {
  const q = query.trim().toLowerCase();
  const visit = (node: FolderNode): FolderNode | null => {
    const folderMatch =
      !q || node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
    const matchedDirectFiles = node.files.filter((f) => {
      if (zoneFilter !== 'all' && f.security_zone !== zoneFilter) return false;
      if (!q) return true;
      return (
        folderMatch ||
        f.title.toLowerCase().includes(q) ||
        f.name.toLowerCase().includes(q) ||
        f.rel_path.toLowerCase().includes(q)
      );
    });
    const matchedSubfolders = node.folders.map(visit).filter(Boolean) as FolderNode[];
    const totalFiles =
      matchedDirectFiles.length + matchedSubfolders.reduce((s, c) => s + c.file_count, 0);
    if (zoneFilter !== 'all' && totalFiles === 0) return null;
    if (q && !folderMatch && totalFiles === 0) return null;
    return {
      ...node,
      folders: matchedSubfolders,
      file_count: zoneFilter === 'all' && !q ? node.file_count : totalFiles,
    };
  };
  return folders.map(visit).filter(Boolean) as FolderNode[];
}

function SidebarTreeBranchRow({
  node,
  depth,
  selectedBranchId,
  expanded,
  isFiltering,
  onToggleExpand,
  onSelectBranch,
}: {
  node: KnowledgeTreeNode;
  depth: number;
  selectedBranchId: string | null;
  expanded: Record<string, boolean>;
  isFiltering: boolean;
  onToggleExpand: (id: string, currentlyOpen: boolean) => void;
  onSelectBranch: (id: string) => void;
}) {
  const hasSubBranches = node.children.length > 0;
  const isOpen = isFiltering ? true : (expanded[node.id] ?? depth === 0);
  const isSelected = selectedBranchId === node.id;
  const dotColor = colorForDomain(node.id, node.color);

  return (
    <div className="hierarchy-branch">
      <div
        className={`tree-row hierarchy-row ${isSelected ? 'active' : ''}`}
        style={{ paddingLeft: `${6 + depth * 12}px` }}
        role="button"
        tabIndex={0}
        onClick={() => onSelectBranch(node.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectBranch(node.id);
          } else if (e.key === 'ArrowRight' && hasSubBranches && !isOpen) {
            e.preventDefault();
            onToggleExpand(node.id, false);
          } else if (e.key === 'ArrowLeft' && hasSubBranches && isOpen) {
            e.preventDefault();
            onToggleExpand(node.id, true);
          }
        }}
      >
        <button
          type="button"
          className="hierarchy-chevron-btn"
          tabIndex={-1}
          aria-label={isOpen ? `Collapse ${node.label}` : `Expand ${node.label}`}
          style={{ visibility: hasSubBranches ? 'visible' : 'hidden' }}
          onClick={(e) => {
            e.stopPropagation();
            if (hasSubBranches) onToggleExpand(node.id, isOpen);
          }}
        >
          {isOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
        </button>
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
      </div>

      {hasSubBranches && isOpen && (
        <div className="hierarchy-children">
          {node.children.map((child) => (
            <SidebarTreeBranchRow
              key={child.id}
              node={child}
              depth={depth + 1}
              selectedBranchId={selectedBranchId}
              expanded={expanded}
              isFiltering={isFiltering}
              onToggleExpand={onToggleExpand}
              onSelectBranch={onSelectBranch}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function SidebarFolderRow({
  node,
  depth,
  selectedFolderPath,
  expanded,
  isFiltering,
  onToggleExpand,
  onSelectFolder,
  onOpenFolderMenu,
}: {
  node: FolderNode;
  depth: number;
  selectedFolderPath: string | null;
  expanded: Record<string, boolean>;
  isFiltering: boolean;
  onToggleExpand: (path: string, currentlyOpen: boolean) => void;
  onSelectFolder: (path: string) => void;
  onOpenFolderMenu: (folder: FolderNode, e: React.MouseEvent<HTMLElement>) => void;
}) {
  const hasSubfolders = node.folders.length > 0;
  const isOpen = isFiltering ? true : (expanded[node.path] ?? false);
  const isSelected = selectedFolderPath === node.path;

  return (
    <div className="hierarchy-branch">
      <div
        className={`tree-row hierarchy-row ${isSelected ? 'active' : ''}`}
        style={{ paddingLeft: `${6 + depth * 12}px` }}
        role="button"
        tabIndex={0}
        data-folder-path={node.path}
        onClick={() => onSelectFolder(node.path)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenFolderMenu(node, e);
        }}
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          window.getSelection()?.removeAllRanges();
          onOpenFolderMenu(node, e);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectFolder(node.path);
          } else if (e.key === 'ArrowRight' && hasSubfolders && !isOpen) {
            e.preventDefault();
            onToggleExpand(node.path, false);
          } else if (e.key === 'ArrowLeft' && hasSubfolders && isOpen) {
            e.preventDefault();
            onToggleExpand(node.path, true);
          }
        }}
      >
        <button
          type="button"
          className="hierarchy-chevron-btn"
          tabIndex={-1}
          aria-label={isOpen ? `Collapse ${node.name}` : `Expand ${node.name}`}
          style={{ visibility: hasSubfolders ? 'visible' : 'hidden' }}
          onClick={(e) => {
            e.stopPropagation();
            if (hasSubfolders) onToggleExpand(node.path, isOpen);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
          }}
        >
          {isOpen ? <IconChevronDown size={11} /> : <IconChevronRight size={11} />}
        </button>
        <span className="folder-icon" aria-hidden="true">
          {isSelected || isOpen ? <IconFolderOpen size={13} /> : <IconFolder size={13} />}
        </span>
        <span className="tree-label" title={`${node.path} — Right-click or double-click for actions`}>
          {node.name}
        </span>
        <span className="tree-count tabular">{node.file_count}</span>
      </div>

      {hasSubfolders && isOpen && (
        <div className="hierarchy-children">
          {node.folders.map((sub) => (
            <SidebarFolderRow
              key={sub.path}
              node={sub}
              depth={depth + 1}
              selectedFolderPath={selectedFolderPath}
              expanded={expanded}
              isFiltering={isFiltering}
              onToggleExpand={onToggleExpand}
              onSelectFolder={onSelectFolder}
              onOpenFolderMenu={onOpenFolderMenu}
            />
          ))}
        </div>
      )}
    </div>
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
    childPaneOpen,
    setChildPaneOpen,
    setCmdOpen,
    setSecurityModalOpen,
    passkeyBannerDismissed,
    dismissPasskeyBanner,
    sseStatus,
    tree,
    treeLoading,
    folders,
    foldersLoading,
    trashCount,
    studioCounts,
    toasts,
    pushToast,
    dismissToast,
    bumpDataVersion,
  } = useBrain();
  const { route, navigate } = useRouter();

  const [explorerMode, setExplorerMode] = useState<'tree' | 'folders'>('tree');
  const [filterText, setFilterText] = useState('');
  const deferredFilter = useDeferredValue(filterText);
  const [zoneFilter, setZoneFilter] = useState<'all' | 'public' | 'private'>('all');
  const [expandedTree, setExpandedTree] = useState<Record<string, boolean>>({});
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [childSelection, setChildSelection] = useState<ChildPaneSelection>({ kind: 'recents' });
  const [enrollingBanner, setEnrollingBanner] = useState(false);
  const [folderMenuTarget, setFolderMenuTarget] = useState<FolderContextTarget | null>(null);

  const handleOpenFolderMenu = (folder: FolderNode, e: React.MouseEvent<HTMLElement>) => {
    setFolderMenuTarget(makeFolderTarget(folder, e));
  };

  const effectiveZone = auth.is_owner ? zoneFilter : 'all';
  const isFiltering = deferredFilter.trim().length > 0;

  const openSelection = (next: ChildPaneSelection) => {
    setChildSelection(next);
    setChildPaneOpen(true);
  };

  const { filteredRoots, unclassifiedCount } = useMemo(() => {
    if (!tree) {
      return { filteredRoots: [] as KnowledgeTreeNode[], unclassifiedCount: 0 };
    }
    const taxonomyRoots: KnowledgeTreeNode[] = [];
    const unclassifiedIds = new Set<string>();

    for (const root of tree.roots) {
      if (root.id === 'unclassified') {
        for (const n of root.notes) unclassifiedIds.add(n.id || n.slug);
      } else {
        taxonomyRoots.push(root);
      }
    }
    for (const n of tree.unclassified_notes ?? []) {
      unclassifiedIds.add(n.id || n.slug);
    }

    const roots = filterTreeHierarchy(taxonomyRoots, deferredFilter, effectiveZone);
    return { filteredRoots: roots, unclassifiedCount: unclassifiedIds.size };
  }, [tree, deferredFilter, effectiveZone]);

  const filteredFolderTree = useMemo(() => {
    if (!folders) return [] as FolderNode[];
    return filterFolderHierarchy(folders.folders, deferredFilter, effectiveZone);
  }, [folders, deferredFilter, effectiveZone]);

  const rootFilesCount = folders?.root_files.length ?? 0;

  const toggleTreeExpand = (id: string, currentlyOpen: boolean) => {
    setExpandedTree((prev) => ({ ...prev, [id]: !currentlyOpen }));
  };

  const toggleFolderExpand = (path: string, currentlyOpen: boolean) => {
    setExpandedFolders((prev) => ({ ...prev, [path]: !currentlyOpen }));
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

  const headerCountLabel =
    explorerMode === 'tree'
      ? tree
        ? `${tree.total_notes.toLocaleString()} notes`
        : '—'
      : folders
        ? `${folders.total_files.toLocaleString()} files`
        : '—';

  const selectedBranchId =
    childPaneOpen && childSelection.kind === 'tree' ? childSelection.branchId : null;
  const selectedFolderPath =
    childPaneOpen && childSelection.kind === 'folder' ? childSelection.folderPath : null;

  const isVisualizeActive =
    route.name === 'tree' || route.name === 'graph' || route.name === 'canvas';
  const visualizeSubLabel =
    route.name === 'tree'
      ? 'Tree'
      : route.name === 'graph'
        ? 'Graph'
        : route.name === 'canvas'
          ? 'Canvas'
          : null;

  const isStudioActive =
    route.name === 'studio-hygiene' ||
    route.name === 'studio-triage' ||
    route.name === 'studio-agents' ||
    route.name === 'studio-conflicts';
  const studioSubLabel =
    route.name === 'studio-hygiene'
      ? 'Hygiene'
      : route.name === 'studio-triage'
        ? 'Triage'
        : route.name === 'studio-agents'
          ? 'Agents'
          : route.name === 'studio-conflicts'
            ? 'Conflicts'
            : null;
  const studioTotalCount =
    trashCount +
    studioCounts.triage_pending +
    studioCounts.proposals_open +
    studioCounts.conflicts_open;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <UiTooltip label="Toggle Primary Sidebar (Pane 1)">
            <UiButton
              size="icon"
              variant={sidebarOpen ? 'default' : 'ghost'}
              aria-label="Toggle Primary Sidebar"
              aria-pressed={sidebarOpen}
              onClick={() => setSidebarOpen((o) => !o)}
            >
              <IconSidebar size={15} />
            </UiButton>
          </UiTooltip>

          <UiTooltip label={childPaneOpen ? 'Collapse Child File List (Pane 2)' : 'Expand Child File List (Pane 2)'}>
            <UiButton
              size="icon"
              variant={childPaneOpen ? 'default' : 'ghost'}
              aria-label="Toggle Child File Sidebar"
              aria-pressed={childPaneOpen}
              onClick={() => setChildPaneOpen((o) => !o)}
            >
              <IconPanelChild size={15} />
            </UiButton>
          </UiTooltip>

          <Link to="/" className="brand-mark" aria-label="Living Brain Home">
            <BrainLogo size={24} variant="lockup" />
          </Link>

          <nav className="topbar-nav" aria-label="Primary navigation" data-nav-ia="grouped-4">
            <Link to="/" className={`nav-pill ${route.name === 'home' ? 'active' : ''}`}>
              <IconHome size={14} />
              <span>Dashboard</span>
            </Link>

            <Link to="/browse" className={`nav-pill ${route.name === 'browse' ? 'active' : ''}`}>
              <IconColumns size={14} />
              <span>Browse</span>
            </Link>

            <UiMenu>
              <UiMenuTrigger
                className={`nav-pill nav-menu-trigger ${isVisualizeActive ? 'active' : ''}`}
                data-nav-group="visualize"
                aria-label="Visualize views menu"
              >
                <IconGraph size={14} />
                <span>Visualize</span>
                {visualizeSubLabel && (
                  <span className="nav-active-sub" aria-hidden="true">
                    <span className="nav-active-dot" />
                    <span>{visualizeSubLabel}</span>
                  </span>
                )}
                <IconChevronDown size={12} className="nav-chevron" />
              </UiMenuTrigger>
              <UiMenuContent align="start" side="bottom" className="nav-dropdown-menu">
                <UiMenuGroup>
                  <UiMenuGroupLabel>Spatial Views</UiMenuGroupLabel>
                  <UiMenuItem
                    value="tree"
                    label="Knowledge Tree"
                    active={route.name === 'tree'}
                    onSelect={() => navigate('/tree')}
                  >
                    <UiMenuItemIcon>
                      <IconTree size={14} />
                    </UiMenuItemIcon>
                    <span className="ui-menu-item-label">Knowledge Tree</span>
                    {route.name === 'tree' && <span className="nav-menu-active-dot" aria-hidden="true" />}
                  </UiMenuItem>
                  <UiMenuItem
                    value="graph"
                    label="Graph View"
                    active={route.name === 'graph'}
                    onSelect={() => navigate('/graph')}
                  >
                    <UiMenuItemIcon>
                      <IconGraph size={14} />
                    </UiMenuItemIcon>
                    <span className="ui-menu-item-label">Graph View</span>
                    {route.name === 'graph' && <span className="nav-menu-active-dot" aria-hidden="true" />}
                  </UiMenuItem>
                  <UiMenuItem
                    value="canvas"
                    label="Canvas Viewer"
                    active={route.name === 'canvas'}
                    onSelect={() => navigate('/canvas/knowledge-tree')}
                  >
                    <UiMenuItemIcon>
                      <IconCanvas size={14} />
                    </UiMenuItemIcon>
                    <span className="ui-menu-item-label">Canvas Viewer</span>
                    {route.name === 'canvas' && <span className="nav-menu-active-dot" aria-hidden="true" />}
                  </UiMenuItem>
                </UiMenuGroup>
              </UiMenuContent>
            </UiMenu>

            {auth.is_owner && (
              <UiMenu>
                <UiMenuTrigger
                  className={`nav-pill nav-menu-trigger ${isStudioActive ? 'active' : ''}`}
                  data-nav-group="studio"
                  aria-label="Owner Studio menu"
                >
                  <IconSpark size={14} />
                  <span>Studio</span>
                  {studioSubLabel && (
                    <span className="nav-active-sub" aria-hidden="true">
                      <span className="nav-active-dot" />
                      <span>{studioSubLabel}</span>
                    </span>
                  )}
                  {studioTotalCount > 0 && (
                    <span
                      className="nav-badge mono tabular"
                      data-studio-badge="total"
                      title={`${studioTotalCount} active Studio item${studioTotalCount === 1 ? '' : 's'}`}
                    >
                      {studioTotalCount}
                    </span>
                  )}
                  <IconChevronDown size={12} className="nav-chevron" />
                </UiMenuTrigger>
                <UiMenuContent align="start" side="bottom" className="nav-dropdown-menu nav-studio-menu">
                  <UiMenuGroup>
                    <UiMenuGroupLabel>Owner Studio</UiMenuGroupLabel>
                    <UiMenuItem
                      value="studio-hygiene"
                      label="Vault Hygiene & Trash"
                      active={route.name === 'studio-hygiene'}
                      onSelect={() => navigate('/studio/hygiene')}
                    >
                      <UiMenuItemIcon>
                        <IconClean size={14} />
                      </UiMenuItemIcon>
                      <span className="ui-menu-item-label">Vault Hygiene &amp; Trash</span>
                      {trashCount > 0 && (
                        <span className="ui-menu-badge mono tabular">{trashCount}</span>
                      )}
                    </UiMenuItem>
                    <UiMenuItem
                      value="studio-triage"
                      label="Jev Triage"
                      active={route.name === 'studio-triage'}
                      onSelect={() => navigate('/studio/triage')}
                    >
                      <UiMenuItemIcon>
                        <IconSpark size={14} />
                      </UiMenuItemIcon>
                      <span className="ui-menu-item-label">Jev Triage</span>
                      {studioCounts.triage_pending > 0 && (
                        <span className="ui-menu-badge is-accent mono tabular">
                          {studioCounts.triage_pending}
                        </span>
                      )}
                    </UiMenuItem>
                    <UiMenuItem
                      value="studio-agents"
                      label="Agent Memory"
                      active={route.name === 'studio-agents'}
                      onSelect={() => navigate('/studio/agents')}
                    >
                      <UiMenuItemIcon>
                        <IconBot size={14} />
                      </UiMenuItemIcon>
                      <span className="ui-menu-item-label">Agent Memory</span>
                      {studioCounts.proposals_open > 0 && (
                        <span className="ui-menu-badge is-warn mono tabular">
                          {studioCounts.proposals_open}
                        </span>
                      )}
                    </UiMenuItem>
                    <UiMenuItem
                      value="studio-conflicts"
                      label="Conflict Forks"
                      active={route.name === 'studio-conflicts'}
                      onSelect={() => navigate('/studio/conflicts')}
                    >
                      <UiMenuItemIcon>
                        <IconAlert size={14} />
                      </UiMenuItemIcon>
                      <span className="ui-menu-item-label">Conflict Forks</span>
                      {studioCounts.conflicts_open > 0 && (
                        <span className="ui-menu-badge is-danger mono tabular">
                          {studioCounts.conflicts_open}
                        </span>
                      )}
                    </UiMenuItem>
                  </UiMenuGroup>
                </UiMenuContent>
              </UiMenu>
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

          <UiMenu>
            <UiMenuTrigger
              className="btn btn-sm btn-accent"
              aria-label="Owner account and security menu"
              data-nav-group="account"
            >
              <IconShield size={13} />
              <span>Security</span>
              <IconChevronDown size={11} className="nav-chevron" />
            </UiMenuTrigger>
            <UiMenuContent align="end" side="bottom" className="account-menu">
              <div className="account-popover-head">
                <div className="eyebrow" style={{ marginBottom: 2 }}>
                  Owner Vault Session
                </div>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                  {auth.email || 'Vault Owner'}
                </div>
                <div
                  className="mono tabular"
                  style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}
                >
                  {auth.passkey_count ?? 0} passkey{(auth.passkey_count ?? 0) === 1 ? '' : 's'} ·{' '}
                  {auth.auth_method || 'session'}
                </div>
              </div>
              <UiMenuSeparator />
              <UiMenuItem
                value="security"
                label="Security & Passkeys"
                onSelect={() => setSecurityModalOpen(true)}
              >
                <UiMenuItemIcon>
                  <IconFingerprint size={14} />
                </UiMenuItemIcon>
                <span className="ui-menu-item-label">Security &amp; Passkeys</span>
              </UiMenuItem>
              <UiMenuSeparator />
              <UiMenuItem
                value="logout"
                label="Sign Out & Lock Vault"
                destructive
                onSelect={() => void handleQuickLogout()}
              >
                <UiMenuItemIcon>
                  <IconLogOut size={14} />
                </UiMenuItemIcon>
                <span className="ui-menu-item-label">Sign Out &amp; Lock Vault</span>
              </UiMenuItem>
            </UiMenuContent>
          </UiMenu>
        </div>
      </header>

      <div className="app-body">
        <aside
          className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`}
          aria-label={explorerMode === 'tree' ? 'Knowledge Tree' : 'Vault Folders'}
          data-pane="primary-sidebar"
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
                placeholder={explorerMode === 'tree' ? 'Filter branches...' : 'Filter folders...'}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                aria-label="Filter hierarchy"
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
            <div className="sidebar-shortcuts">
              <button
                type="button"
                className={`tree-row ${
                  childPaneOpen && childSelection.kind === 'recents' ? 'active' : ''
                }`}
                onClick={() => openSelection({ kind: 'recents' })}
                data-shortcut="recents"
              >
                <IconClock size={13} />
                <span className="tree-label">Recents</span>
              </button>

              <Link
                to="/browse"
                className={`tree-row ${route.name === 'browse' ? 'active' : ''}`}
                data-shortcut="miller"
              >
                <IconColumns size={13} />
                <span className="tree-label">Miller Columns</span>
              </Link>

              {auth.is_owner && (
                <Link
                  to="/studio/hygiene"
                  className={`tree-row ${route.name === 'studio-hygiene' ? 'active' : ''}`}
                  data-shortcut="hygiene"
                >
                  <IconClean size={13} />
                  <span className="tree-label">Vault Hygiene &amp; Trash</span>
                  <span
                    className={`trash-count-pill mono tabular ${trashCount > 0 ? 'has-items' : ''}`}
                    title={`${trashCount} item${trashCount === 1 ? '' : 's'} in 30-day Trash Bin`}
                  >
                    {trashCount}
                  </span>
                </Link>
              )}
            </div>

            <div className="sidebar-section-label">
              {explorerMode === 'tree' ? 'Hierarchy · Branches' : 'Hierarchy · Folders'}
            </div>

            {explorerMode === 'tree' ? (
              treeLoading && !tree ? (
                <div style={{ padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <DitherSkeleton height={12} width="78%" />
                  <DitherSkeleton height={12} width="64%" />
                  <DitherSkeleton height={12} width="86%" />
                </div>
              ) : filteredRoots.length === 0 && unclassifiedCount === 0 ? (
                <div style={{ padding: '10px 8px', color: 'var(--ink-3)', fontSize: 12 }}>
                  No matching branches.
                </div>
              ) : (
                <div className="hierarchy-list" data-explorer="tree-hierarchy">
                  {filteredRoots.map((root) => (
                    <SidebarTreeBranchRow
                      key={root.id}
                      node={root}
                      depth={0}
                      selectedBranchId={selectedBranchId}
                      expanded={expandedTree}
                      isFiltering={isFiltering}
                      onToggleExpand={toggleTreeExpand}
                      onSelectBranch={(id) => openSelection({ kind: 'tree', branchId: id })}
                    />
                  ))}

                  {unclassifiedCount > 0 && (
                    <button
                      type="button"
                      className={`tree-row hierarchy-row ${
                        childPaneOpen && childSelection.kind === 'unclassified' ? 'active' : ''
                      }`}
                      style={{ paddingLeft: '22px', marginTop: 4 }}
                      onClick={() => openSelection({ kind: 'unclassified' })}
                    >
                      <IconInbox size={13} />
                      <span className="tree-label">Inbox / Unclassified</span>
                      <span className="tree-count tabular">{unclassifiedCount}</span>
                    </button>
                  )}
                </div>
              )
            ) : foldersLoading && !folders ? (
              <div style={{ padding: '10px 8px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <DitherSkeleton height={12} width="72%" />
                <DitherSkeleton height={12} width="84%" />
                <DitherSkeleton height={12} width="60%" />
              </div>
            ) : filteredFolderTree.length === 0 && rootFilesCount === 0 ? (
              <div style={{ padding: '10px 8px', color: 'var(--ink-3)', fontSize: 12 }}>
                No matching folders.
              </div>
            ) : (
              <div className="hierarchy-list" data-explorer="folders-hierarchy">
                {filteredFolderTree.map((folder) => (
                  <SidebarFolderRow
                    key={folder.path}
                    node={folder}
                    depth={0}
                    selectedFolderPath={selectedFolderPath}
                    expanded={expandedFolders}
                    isFiltering={isFiltering}
                    onToggleExpand={toggleFolderExpand}
                    onSelectFolder={(path) => openSelection({ kind: 'folder', folderPath: path })}
                    onOpenFolderMenu={handleOpenFolderMenu}
                  />
                ))}
                {rootFilesCount > 0 && (
                  <button
                    type="button"
                    className={`tree-row hierarchy-row ${
                      childPaneOpen && childSelection.kind === 'vault-root' ? 'active' : ''
                    }`}
                    style={{ paddingLeft: '22px', marginTop: 4 }}
                    onClick={() => openSelection({ kind: 'vault-root' })}
                  >
                    <IconFolder size={13} />
                    <span className="tree-label">Vault Root Files</span>
                    <span className="tree-count tabular">{rootFilesCount}</span>
                  </button>
                )}
              </div>
            )}

            <div className="sidebar-section-label">Spatial Views</div>
            <Link to="/tree" className={`tree-row ${route.name === 'tree' ? 'active' : ''}`}>
              <IconTree size={13} />
              <span className="tree-label">Interactive D3 Tree</span>
            </Link>
            <Link to="/graph" className={`tree-row ${route.name === 'graph' ? 'active' : ''}`}>
              <IconGraph size={13} />
              <span className="tree-label">60 FPS Graph View</span>
            </Link>
            <Link
              to="/canvas/knowledge-tree"
              className={`tree-row ${route.name === 'canvas' ? 'active' : ''}`}
            >
              <IconCanvas size={13} />
              <span className="tree-label">Knowledge Tree.canvas</span>
            </Link>

            {auth.is_owner && (
              <>
                <div className="sidebar-section-label">Owner Studio</div>
                <Link
                  to="/studio/triage"
                  className={`tree-row ${route.name === 'studio-triage' ? 'active' : ''}`}
                >
                  <IconSpark size={13} />
                  <span className="tree-label">Jev Triage Console</span>
                </Link>
                <Link
                  to="/studio/agents"
                  className={`tree-row ${route.name === 'studio-agents' ? 'active' : ''}`}
                >
                  <IconBot size={13} />
                  <span className="tree-label">Agent Memory &amp; Git</span>
                </Link>
                <Link
                  to="/studio/conflicts"
                  className={`tree-row ${route.name === 'studio-conflicts' ? 'active' : ''}`}
                >
                  <IconAlert size={13} />
                  <span className="tree-label">Conflict Forks</span>
                </Link>
              </>
            )}
          </div>

          <SidebarDeviceWidget />
        </aside>

        <ChildNoteList
          selection={childSelection}
          open={childPaneOpen}
          zoneFilter={effectiveZone}
          onSelect={openSelection}
          onClose={() => setChildPaneOpen(false)}
          onOpenFolderMenu={handleOpenFolderMenu}
        />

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

      <FolderContextMenu
        target={folderMenuTarget}
        onClose={() => setFolderMenuTarget(null)}
        onOpenFolder={(folderPath) => {
          setExplorerMode('folders');
          openSelection({ kind: 'folder', folderPath });
        }}
        onFolderRenamed={(oldPath, newPath) => {
          setExpandedFolders((prev) => {
            const next: Record<string, boolean> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (k === oldPath) next[newPath] = v;
              else if (k.startsWith(`${oldPath}/`)) next[`${newPath}${k.slice(oldPath.length)}`] = v;
              else next[k] = v;
            }
            return next;
          });
          setChildSelection((prev) => {
            if (prev.kind !== 'folder') return prev;
            if (prev.folderPath === oldPath) return { kind: 'folder', folderPath: newPath };
            if (prev.folderPath.startsWith(`${oldPath}/`)) {
              return { kind: 'folder', folderPath: `${newPath}${prev.folderPath.slice(oldPath.length)}` };
            }
            return prev;
          });
        }}
        onFolderTrashed={(trashedPath, res) => {
          setExpandedFolders((prev) => {
            const next: Record<string, boolean> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (k !== trashedPath && !k.startsWith(`${trashedPath}/`)) {
                next[k] = v;
              }
            }
            return next;
          });
          if (
            childSelection.kind === 'folder' &&
            (childSelection.folderPath === trashedPath ||
              childSelection.folderPath.startsWith(`${trashedPath}/`))
          ) {
            setChildSelection({ kind: 'recents' });
            setChildPaneOpen(false);
          }
          if ((route.name === 'note' || route.name === 'canvas') && res) {
            const activeSlug = route.slug;
            const trashedMatched = res.trashed_items.some((item) => {
              const fileBase = (item.original_rel_path.split('/').pop() || '').replace(
                /\.(md|canvas)$/i,
                '',
              );
              return slugify(fileBase) === activeSlug || slugify(item.title) === activeSlug;
            });
            if (trashedMatched) {
              navigate('/');
            }
          }
        }}
      />

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind}`}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{t.title}</div>
                {t.detail && (
                  <div style={{ color: 'var(--ink-2)', fontSize: 12, marginTop: 2 }}>{t.detail}</div>
                )}
                {t.action && (
                  <button
                    type="button"
                    className="toast-action-btn"
                    onClick={() => {
                      const fn = t.action?.onClick;
                      dismissToast(t.id);
                      if (fn) void fn();
                    }}
                  >
                    {t.action.label}
                  </button>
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
