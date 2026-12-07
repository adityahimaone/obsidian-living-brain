import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { useRouter } from '@/lib/router';
import type {
  FolderFileItem,
  FolderNode,
  KnowledgeTreeNode,
  TreeNoteItem,
} from '@/types/brain';
import {
  CreateNoteDialog,
  MoveNoteDialog,
  RenameNoteDialog,
  TrashNoteDialog,
} from './NoteActionModals';
import { ChildListSkeleton } from './Skeletons';
import {
  UiButton,
  UiCheckbox,
  UiSelect,
  UiTooltip,
  type UiSelectOption,
} from '@/components/ui';
import {
  IconCanvas,
  IconChevronRight,
  IconClock,
  IconEdit,
  IconFile,
  IconFolder,
  IconFolderMove,
  IconGlobe,
  IconListChecks,
  IconLock,
  IconPlus,
  IconRename,
  IconTrash,
  IconX,
} from './Icons';

export type ChildPaneSelection =
  | { kind: 'recents' }
  | { kind: 'tree'; branchId: string }
  | { kind: 'unclassified' }
  | { kind: 'folder'; folderPath: string }
  | { kind: 'vault-root' };

export type ChildSortMode = 'name-asc' | 'name-desc' | 'updated' | 'words' | 'backlinks';

const CHILD_SORT_OPTIONS: ReadonlyArray<UiSelectOption<ChildSortMode>> = [
  { value: 'updated', label: 'Updated' },
  { value: 'name-asc', label: 'Name ↑' },
  { value: 'name-desc', label: 'Name ↓' },
  { value: 'words', label: 'Words' },
  { value: 'backlinks', label: 'Backlinks' },
];

interface ChildRowItem {
  key: string;
  kind: 'note' | 'canvas';
  slug: string;
  title: string;
  relPath: string;
  excerpt: string;
  wordCount: number;
  backlinkCount: number;
  updatedAt: string;
  securityZone: 'public' | 'private';
  treePath?: string | null;
}

interface BreadcrumbSegment {
  label: string;
  onClick?: () => void;
}

interface SubChip {
  key: string;
  label: string;
  count: number;
  folder?: FolderNode;
  onClick: () => void;
}

const PAGE_STEP = 120;

function findTreeNode(
  roots: KnowledgeTreeNode[],
  id: string,
): { node: KnowledgeTreeNode; trail: KnowledgeTreeNode[] } | null {
  for (const r of roots) {
    if (r.id === id) return { node: r, trail: [r] };
    const sub = findTreeNode(r.children, id);
    if (sub) return { node: sub.node, trail: [r, ...sub.trail] };
  }
  return null;
}

function collectBranchNotes(node: KnowledgeTreeNode): TreeNoteItem[] {
  const seen = new Set<string>();
  const out: TreeNoteItem[] = [];
  const walk = (n: KnowledgeTreeNode) => {
    for (const item of n.notes) {
      const k = item.slug || item.id;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(item);
      }
    }
    for (const child of n.children) walk(child);
  };
  walk(node);
  return out;
}

function findFolderNode(
  nodes: FolderNode[],
  path: string,
): { node: FolderNode; trail: FolderNode[] } | null {
  for (const n of nodes) {
    if (n.path === path) return { node: n, trail: [n] };
    if (path.startsWith(`${n.path}/`)) {
      const sub = findFolderNode(n.folders, path);
      if (sub) return { node: sub.node, trail: [n, ...sub.trail] };
    }
  }
  return null;
}

function collectFolderFiles(node: FolderNode, recursive: boolean): FolderFileItem[] {
  if (!recursive) return node.files;
  const out: FolderFileItem[] = [...node.files];
  for (const sub of node.folders) {
    out.push(...collectFolderFiles(sub, true));
  }
  return out;
}

function relativeSubPath(relPath: string, baseDir?: string): string {
  if (!relPath) return '';
  if (baseDir && relPath.startsWith(`${baseDir}/`)) {
    const rest = relPath.slice(baseDir.length + 1);
    const parts = rest.split('/');
    parts.pop();
    return parts.join('/');
  }
  const parts = relPath.split('/');
  parts.pop();
  return parts.join('/');
}

export function ChildNoteList({
  selection,
  open,
  zoneFilter,
  onSelect,
  onClose,
  onOpenFolderMenu,
}: {
  selection: ChildPaneSelection;
  open: boolean;
  zoneFilter: 'all' | 'public' | 'private';
  onSelect: (next: ChildPaneSelection) => void;
  onClose: () => void;
  onOpenFolderMenu?: (folder: FolderNode, e: React.MouseEvent<HTMLElement>) => void;
}) {
  const {
    auth,
    tree,
    folders,
    recentNotes,
    recentNotesLoading,
    refreshRecentNotes,
    pushToast,
    dismissToast,
    bumpDataVersion,
    refreshTrashCount,
    setTrashCount,
    optimisticRemove,
  } = useBrain();
  const { route, navigate } = useRouter();

  const [filterText, setFilterText] = useState('');
  const deferredFilter = useDeferredValue(filterText);
  const [sortMode, setSortMode] = useState<ChildSortMode>('updated');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [lastCheckedIdx, setLastCheckedIdx] = useState<number | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number>(0);
  const [visibleLimit, setVisibleLimit] = useState<number>(PAGE_STEP);

  // CRUD dialog states
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ChildRowItem | null>(null);
  const [moveSingleTarget, setMoveSingleTarget] = useState<ChildRowItem | null>(null);
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [trashTarget, setTrashTarget] = useState<ChildRowItem | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const activeSlug = route.name === 'note' ? route.slug : undefined;
  const activeCanvasSlug = route.name === 'canvas' ? route.slug : undefined;

  const selectionKey =
    selection.kind === 'tree'
      ? `tree:${selection.branchId}`
      : selection.kind === 'folder'
        ? `folder:${selection.folderPath}`
        : selection.kind;

  useEffect(() => {
    setFilterText('');
    setSelectedPaths(new Set());
    setLastCheckedIdx(null);
    setSelectMode(false);
    setFocusedIdx(0);
    setVisibleLimit(PAGE_STEP);
  }, [selectionKey]);

  useEffect(() => {
    if (open && selection.kind === 'recents' && recentNotes.length === 0 && !recentNotesLoading) {
      void refreshRecentNotes();
    }
  }, [open, selection.kind, recentNotes.length, recentNotesLoading, refreshRecentNotes]);

  const { breadcrumbs, subChips, rawItems, defaultNewFolder, defaultNewTreePath, baseDir } =
    useMemo(() => {
      const crumbs: BreadcrumbSegment[] = [];
      const chips: SubChip[] = [];
      let items: ChildRowItem[] = [];
      let newFolder = '00-Inbox';
      let newTreePath: string | null = null;
      let folderBase: string | undefined;

      if (selection.kind === 'recents') {
        crumbs.push({ label: 'Recents' });
        items = recentNotes.map((n) => ({
          key: `note:${n.slug}:${n.rel_path}`,
          kind: 'note',
          slug: n.slug,
          title: n.title,
          relPath: n.rel_path,
          excerpt: n.excerpt || '',
          wordCount: n.word_count ?? 0,
          backlinkCount: n.backlink_count ?? 0,
          updatedAt: n.updated_at || '',
          securityZone: n.security_zone,
          treePath: n.tree_path,
        }));
      } else if (selection.kind === 'unclassified') {
        crumbs.push({ label: 'Knowledge Tree' }, { label: 'Inbox / Unclassified' });
        const rawUnclassified = [
          ...(tree?.roots.find((r) => r.id === 'unclassified')?.notes ?? []),
          ...(tree?.unclassified_notes ?? []),
        ];
        const dedup = new Map<string, TreeNoteItem>();
        for (const n of rawUnclassified) {
          dedup.set(n.slug || n.id, n);
        }
        items = Array.from(dedup.values()).map((n) => ({
          key: `note:${n.slug}:${n.rel_path ?? n.id}`,
          kind: 'note',
          slug: n.slug,
          title: n.title,
          relPath: n.rel_path || '',
          excerpt: n.excerpt || '',
          wordCount: n.word_count ?? 0,
          backlinkCount: n.backlink_count ?? 0,
          updatedAt: n.updated_at || '',
          securityZone: n.security_zone,
        }));
        newFolder = '00-Inbox';
      } else if (selection.kind === 'tree') {
        const found = findTreeNode(tree?.roots ?? [], selection.branchId);
        if (found) {
          for (const seg of found.trail) {
            crumbs.push({
              label: seg.label,
              onClick: () => onSelect({ kind: 'tree', branchId: seg.id }),
            });
          }
          for (const child of found.node.children) {
            chips.push({
              key: child.id,
              label: child.label,
              count: child.note_count,
              onClick: () => onSelect({ kind: 'tree', branchId: child.id }),
            });
          }
          const branchNotes = collectBranchNotes(found.node);
          items = branchNotes.map((n) => ({
            key: `note:${n.slug}:${n.rel_path ?? n.id}`,
            kind: 'note',
            slug: n.slug,
            title: n.title,
            relPath: n.rel_path || '',
            excerpt: n.excerpt || '',
            wordCount: n.word_count ?? 0,
            backlinkCount: n.backlink_count ?? 0,
            updatedAt: n.updated_at || '',
            securityZone: n.security_zone,
            treePath: found.node.id,
          }));
          newFolder = found.node.disk_dir || '00-Inbox';
          newTreePath = found.node.id;
        } else {
          crumbs.push({ label: selection.branchId });
        }
      } else if (selection.kind === 'vault-root') {
        crumbs.push({ label: 'Obsidian' }, { label: 'Vault Root' });
        for (const f of folders?.folders ?? []) {
          chips.push({
            key: f.path,
            label: f.name,
            count: f.file_count,
            folder: f,
            onClick: () => onSelect({ kind: 'folder', folderPath: f.path }),
          });
        }
        items = (folders?.root_files ?? []).map((f) => ({
          key: `${f.kind}:${f.slug}:${f.rel_path}`,
          kind: f.kind,
          slug: f.slug,
          title: f.kind === 'canvas' ? f.name : f.title || f.name.replace(/\.md$/i, ''),
          relPath: f.rel_path,
          excerpt: f.excerpt || '',
          wordCount: f.word_count ?? 0,
          backlinkCount: f.backlink_count ?? 0,
          updatedAt: f.updated_at || '',
          securityZone: f.security_zone,
          treePath: f.tree_path,
        }));
        newFolder = '';
      } else if (selection.kind === 'folder') {
        const found = findFolderNode(folders?.folders ?? [], selection.folderPath);
        if (found) {
          for (const seg of found.trail) {
            crumbs.push({
              label: seg.name,
              onClick: () => onSelect({ kind: 'folder', folderPath: seg.path }),
            });
          }
          for (const sub of found.node.folders) {
            chips.push({
              key: sub.path,
              label: sub.name,
              count: sub.file_count,
              folder: sub,
              onClick: () => onSelect({ kind: 'folder', folderPath: sub.path }),
            });
          }
          // Show direct files if present; if a container folder has only nested files, show recursive files so pane is never dead-empty!
          const direct = found.node.files;
          const folderFiles =
            direct.length > 0 ? direct : collectFolderFiles(found.node, true);
          items = folderFiles.map((f) => ({
            key: `${f.kind}:${f.slug}:${f.rel_path}`,
            kind: f.kind,
            slug: f.slug,
            title: f.kind === 'canvas' ? f.name : f.title || f.name.replace(/\.md$/i, ''),
            relPath: f.rel_path,
            excerpt: f.excerpt || '',
            wordCount: f.word_count ?? 0,
            backlinkCount: f.backlink_count ?? 0,
            updatedAt: f.updated_at || '',
            securityZone: f.security_zone,
            treePath: f.tree_path,
          }));
          newFolder = found.node.path;
          folderBase = found.node.path;
        } else {
          crumbs.push({ label: selection.folderPath });
          newFolder = selection.folderPath;
          folderBase = selection.folderPath;
        }
      }

      return {
        breadcrumbs: crumbs,
        subChips: chips,
        rawItems: items,
        defaultNewFolder: newFolder,
        defaultNewTreePath: newTreePath,
        baseDir: folderBase,
      };
    }, [selection, recentNotes, tree, folders, onSelect]);

  const filteredAndSorted = useMemo(() => {
    const q = deferredFilter.trim().toLowerCase();
    const list = rawItems.filter((item) => {
      if (zoneFilter !== 'all' && item.securityZone !== zoneFilter) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.relPath.toLowerCase().includes(q) ||
        item.excerpt.toLowerCase().includes(q)
      );
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      switch (sortMode) {
        case 'name-asc':
          return a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });
        case 'name-desc':
          return b.title.localeCompare(a.title, undefined, { sensitivity: 'base', numeric: true });
        case 'words':
          return b.wordCount - a.wordCount || a.title.localeCompare(b.title);
        case 'backlinks':
          return b.backlinkCount - a.backlinkCount || a.title.localeCompare(b.title);
        case 'updated':
        default: {
          const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
          const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
          return tb - ta || a.title.localeCompare(b.title);
        }
      }
    });
    return sorted;
  }, [rawItems, deferredFilter, zoneFilter, sortMode]);

  const visibleItems = useMemo(
    () => filteredAndSorted.slice(0, visibleLimit),
    [filteredAndSorted, visibleLimit],
  );
  const remainingCount = Math.max(0, filteredAndSorted.length - visibleItems.length);

  const openItem = useCallback(
    (item: ChildRowItem, editMode = false) => {
      if (item.kind === 'canvas') {
        navigate(`/canvas/${encodeURIComponent(item.slug)}`);
      } else {
        navigate(`/n/${encodeURIComponent(item.slug)}${editMode ? '?edit=1' : ''}`);
      }
      if (window.innerWidth < 1120) {
        onClose();
      }
    },
    [navigate, onClose],
  );

  const handleToggleSelectRow = useCallback(
    (idx: number, path: string, shiftKey: boolean) => {
      if (!path) return;
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastCheckedIdx !== null) {
          const start = Math.min(lastCheckedIdx, idx);
          const end = Math.max(lastCheckedIdx, idx);
          const shouldCheck = !prev.has(path);
          for (let i = start; i <= end; i++) {
            const p = visibleItems[i]?.relPath;
            if (p) {
              if (shouldCheck) next.add(p);
              else next.delete(p);
            }
          }
        } else {
          if (next.has(path)) next.delete(path);
          else next.add(path);
        }
        return next;
      });
      setLastCheckedIdx(idx);
    },
    [lastCheckedIdx, visibleItems],
  );

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (visibleItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusedIdx((i) => Math.min(visibleItems.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusedIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = visibleItems[focusedIdx];
      if (target) openItem(target, false);
    } else if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) return;
      const target = visibleItems[focusedIdx];
      if (target && target.kind === 'note' && auth.is_owner) {
        e.preventDefault();
        openItem(target, true);
      }
    }
  };

  const handleSingleTrash = () => {
    if (!trashTarget) return;
    const target = trashTarget;
    const itemTitle = target.title;

    // 0 ms optimistic delete: dismiss dialog, prune BrainContext immediately
    setTrashTarget(null);
    const rollback = optimisticRemove({ paths: [target.relPath] });
    if (activeSlug === target.slug) {
      navigate('/');
    }

    const trashPromise = brainApi.trashNote(target.slug, 'manual');
    const toastId = pushToast({
      kind: 'info',
      title: 'Moved to Trash',
      detail: `${itemTitle} (30-day Trash Bin).`,
      action: {
        label: 'Undo',
        onClick: async () => {
          try {
            const res = await trashPromise;
            const trashId = res.trashed_item?.id;
            if (!trashId) return;
            const restored = await brainApi.restoreTrashedItem(trashId);
            if (typeof restored.trash_count === 'number') {
              setTrashCount(restored.trash_count);
            }
            bumpDataVersion();
            void refreshTrashCount();
            pushToast({
              kind: 'success',
              title: 'Restored from Trash',
              detail: restored.restored_rel_path || itemTitle,
            });
          } catch (err) {
            pushToast({
              kind: 'error',
              title: 'Restore failed',
              detail: err instanceof Error ? err.message : 'Unable to restore',
            });
          }
        },
      },
    });

    void trashPromise
      .then((res) => {
        if (typeof res.trash_count === 'number') {
          setTrashCount(res.trash_count);
        }
      })
      .catch((err) => {
        rollback();
        dismissToast(toastId);
        pushToast({
          kind: 'error',
          title: 'Trash failed',
          detail: err instanceof Error ? err.message : 'Unable to move to Trash — view restored.',
        });
      });
  };

  const handleBulkTrash = () => {
    const paths = Array.from(selectedPaths);
    if (paths.length === 0) return;

    const prevSelection = new Set(selectedPaths);
    const prevSelectMode = selectMode;

    // 0 ms optimistic bulk delete
    setSelectedPaths(new Set());
    setSelectMode(false);
    const rollback = optimisticRemove({ paths });

    const count = paths.length;
    const bulkPromise = brainApi.bulkTrash(paths, 'manual_bulk');
    const toastId = pushToast({
      kind: 'info',
      title: `Moved ${count} item${count === 1 ? '' : 's'} to Trash`,
      detail: 'Synced across devices · recoverable for 30 days.',
      action: {
        label: 'Undo',
        onClick: async () => {
          try {
            const res = await bulkPromise;
            const ids = res.trashed_items.map((item) => item.id).filter(Boolean);
            if (ids.length === 0) return;
            if (ids.length === 1) {
              const restored = await brainApi.restoreTrashedItem(ids[0]);
              if (typeof restored.trash_count === 'number') {
                setTrashCount(restored.trash_count);
              }
            } else {
              const restored = await brainApi.bulkRestoreTrash(ids);
              if (typeof restored.trash_count === 'number') {
                setTrashCount(restored.trash_count);
              }
            }
            bumpDataVersion();
            void refreshTrashCount();
            pushToast({
              kind: 'success',
              title: `Restored ${ids.length} item${ids.length === 1 ? '' : 's'}`,
              detail: 'Returned to active vault.',
            });
          } catch (err) {
            pushToast({
              kind: 'error',
              title: 'Undo failed',
              detail: err instanceof Error ? err.message : 'Unable to restore items',
            });
          }
        },
      },
    });

    void bulkPromise
      .then((res) => {
        if (typeof res.trash_count === 'number') {
          setTrashCount(res.trash_count);
        }
        if (res.failed.length > 0) {
          bumpDataVersion();
          pushToast({
            kind: 'warn',
            title: `${res.failed.length} item${res.failed.length === 1 ? '' : 's'} could not be trashed`,
            detail: res.failed[0]?.error,
          });
        }
      })
      .catch((err) => {
        rollback();
        setSelectedPaths(prevSelection);
        setSelectMode(prevSelectMode);
        dismissToast(toastId);
        pushToast({
          kind: 'error',
          title: 'Bulk trash failed',
          detail: err instanceof Error ? err.message : 'Unable to move selected items — restored.',
        });
      });
  };

  if (!open) return null;

  return (
    <>
      <div
        className="child-pane-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        className="child-pane"
        aria-label="Child File Sidebar"
        data-pane="child-files"
      >
        <div className="child-pane-header">
          <div className="child-pane-top-row">
            <nav className="child-breadcrumbs" aria-label="Selected branch breadcrumb">
              {selection.kind === 'recents' && (
                <IconClock size={12} className="child-breadcrumb-icon" />
              )}
              {breadcrumbs.map((seg, i) => (
                <React.Fragment key={`${seg.label}-${i}`}>
                  {i > 0 && <IconChevronRight size={11} className="child-breadcrumb-sep" />}
                  {seg.onClick && i < breadcrumbs.length - 1 ? (
                    <button
                      type="button"
                      className="child-breadcrumb-btn"
                      onClick={seg.onClick}
                      title={seg.label}
                    >
                      {seg.label}
                    </button>
                  ) : (
                    <span className="child-breadcrumb-current" title={seg.label}>
                      {seg.label}
                    </span>
                  )}
                </React.Fragment>
              ))}
            </nav>

            <div className="child-pane-head-actions">
              <span className="child-pane-count mono tabular" title="Total notes in view">
                {filteredAndSorted.length}
              </span>
              {auth.is_owner && (
                <>
                  <UiTooltip label={`New note in ${defaultNewFolder || 'Vault Root'}`}>
                    <UiButton
                      size="icon"
                      className="child-head-btn"
                      aria-label="Create new note in current folder"
                      onClick={() => setCreateOpen(true)}
                    >
                      <IconPlus size={13} />
                    </UiButton>
                  </UiTooltip>
                  <UiTooltip label={selectMode ? 'Exit multi-select' : 'Multi-select notes'}>
                    <UiButton
                      size="icon"
                      variant={selectMode ? 'primary' : 'ghost'}
                      className="child-head-btn"
                      aria-label="Toggle multi-select mode"
                      aria-pressed={selectMode}
                      onClick={() => {
                        setSelectMode((m) => {
                          if (m) {
                            setSelectedPaths(new Set());
                            setLastCheckedIdx(null);
                          }
                          return !m;
                        });
                      }}
                    >
                      <IconListChecks size={13} />
                    </UiButton>
                  </UiTooltip>
                </>
              )}
              <UiTooltip label="Collapse file list">
                <UiButton
                  size="icon"
                  variant="ghost"
                  className="child-head-btn"
                  aria-label="Collapse Child File Sidebar"
                  onClick={onClose}
                >
                  <IconX size={13} />
                </UiButton>
              </UiTooltip>
            </div>
          </div>

          {subChips.length > 0 && (
            <div className="child-subchips" aria-label="Child folders or sub-branches">
              {subChips.slice(0, 14).map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  className="child-subchip"
                  data-folder-path={chip.folder?.path}
                  onClick={chip.onClick}
                  onContextMenu={
                    chip.folder && onOpenFolderMenu
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onOpenFolderMenu(chip.folder!, e);
                        }
                      : undefined
                  }
                  onDoubleClick={
                    chip.folder && onOpenFolderMenu
                      ? (e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          window.getSelection()?.removeAllRanges();
                          onOpenFolderMenu(chip.folder!, e);
                        }
                      : undefined
                  }
                  title={
                    chip.folder
                      ? `${chip.folder.path} (${chip.count}) — Right-click or double-click for actions`
                      : `Open ${chip.label} (${chip.count})`
                  }
                >
                  <IconFolder size={11} />
                  <span className="child-subchip-label">{chip.label}</span>
                  <span className="child-subchip-count mono tabular">{chip.count}</span>
                </button>
              ))}
            </div>
          )}

          <div className="child-controls-row">
            <div className="sidebar-filter-wrap" style={{ flex: 1 }}>
              <input
                type="search"
                className="sidebar-filter-input"
                placeholder="Filter files..."
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                aria-label="Filter files in selected branch or folder"
              />
              {filterText.length > 0 && (
                <button
                  type="button"
                  className="sidebar-filter-clear"
                  onClick={() => setFilterText('')}
                  aria-label="Clear file filter"
                >
                  <IconX size={11} />
                </button>
              )}
            </div>

            <UiSelect<ChildSortMode>
              size="sm"
              className="child-sort-select"
              value={sortMode}
              onValueChange={setSortMode}
              options={CHILD_SORT_OPTIONS}
              align="end"
              aria-label="Sort files"
            />
          </div>
        </div>

        <div
          ref={listRef}
          className="child-pane-list"
          tabIndex={0}
          onKeyDown={handleListKeyDown}
          role="listbox"
          aria-label="Notes in selected location"
        >
          {selection.kind === 'recents' && recentNotesLoading && recentNotes.length === 0 ? (
            <ChildListSkeleton rows={8} />
          ) : visibleItems.length === 0 ? (
            <div className="child-pane-empty">
              <div>No notes match this filter.</div>
              {auth.is_owner && (
                <UiButton
                  size="sm"
                  variant="primary"
                  style={{ marginTop: 10 }}
                  onClick={() => setCreateOpen(true)}
                >
                  <IconPlus size={12} />
                  <span>New Note Here</span>
                </UiButton>
              )}
            </div>
          ) : (
            <>
              {visibleItems.map((item, idx) => {
                const isActive =
                  item.kind === 'canvas'
                    ? activeCanvasSlug === item.slug
                    : activeSlug === item.slug;
                const isChecked = selectedPaths.has(item.relPath);
                const isFocused = focusedIdx === idx;
                const subPath = relativeSubPath(item.relPath, baseDir);

                return (
                  <div
                    key={item.key}
                    role="option"
                    aria-selected={isActive || isChecked}
                    className={`child-note-row ${isActive ? 'active' : ''} ${
                      isFocused ? 'focused' : ''
                    } ${isChecked ? 'checked' : ''}`}
                    onClick={(e) => {
                      setFocusedIdx(idx);
                      if (selectMode) {
                        handleToggleSelectRow(idx, item.relPath, e.shiftKey);
                      } else {
                        openItem(item, false);
                      }
                    }}
                  >
                    {selectMode && (
                      <UiCheckbox
                        className="child-row-checkbox"
                        checked={isChecked}
                        onClick={(e) => e.stopPropagation()}
                        onCheckedChange={(_next, shiftKey) =>
                          handleToggleSelectRow(idx, item.relPath, shiftKey)
                        }
                        aria-label={`Select ${item.title}`}
                      />
                    )}

                    <div className="child-row-main">
                      <div className="child-row-line1">
                        <span className="child-row-icon" aria-hidden="true">
                          {item.kind === 'canvas' ? <IconCanvas size={12} /> : <IconFile size={12} />}
                        </span>
                        <span className="child-row-title" title={item.relPath || item.title}>
                          {item.title}
                        </span>
                        {item.kind === 'note' &&
                          (item.securityZone === 'public' ? (
                            <IconGlobe size={11} className="child-row-zone" />
                          ) : (
                            <IconLock size={11} className="child-row-zone" />
                          ))}
                      </div>

                      {item.excerpt && (
                        <div className="child-row-excerpt">{item.excerpt}</div>
                      )}

                      <div className="child-row-meta mono tabular">
                        {subPath && (
                          <span className="child-row-path" title={item.relPath}>
                            {subPath}
                          </span>
                        )}
                        {item.updatedAt && <span>{formatRelativeTime(item.updatedAt)}</span>}
                        {item.kind === 'note' && <span>{item.wordCount}w</span>}
                        {item.backlinkCount > 0 && (
                          <span
                            className="child-backlink-badge"
                            title={`${item.backlinkCount} incoming backlinks`}
                          >
                            ↔ {item.backlinkCount}
                          </span>
                        )}
                      </div>
                    </div>

                    {auth.is_owner && !selectMode && item.kind === 'note' && (
                      <div
                        className="child-row-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="child-row-act-btn"
                          title="Edit note (e)"
                          aria-label={`Edit ${item.title}`}
                          onClick={() => openItem(item, true)}
                        >
                          <IconEdit size={11} />
                        </button>
                        <button
                          type="button"
                          className="child-row-act-btn"
                          title="Rename note"
                          aria-label={`Rename ${item.title}`}
                          onClick={() => setRenameTarget(item)}
                        >
                          <IconRename size={11} />
                        </button>
                        <button
                          type="button"
                          className="child-row-act-btn"
                          title="Move to folder"
                          aria-label={`Move ${item.title}`}
                          onClick={() => setMoveSingleTarget(item)}
                        >
                          <IconFolderMove size={11} />
                        </button>
                        <button
                          type="button"
                          className="child-row-act-btn is-danger"
                          title="Move to Trash"
                          aria-label={`Trash ${item.title}`}
                          onClick={() => setTrashTarget(item)}
                        >
                          <IconTrash size={11} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              {remainingCount > 0 && (
                <div className="child-load-more">
                  <button
                    type="button"
                    className="tree-show-more-btn mono tabular"
                    onClick={() => setVisibleLimit((n) => n + PAGE_STEP)}
                  >
                    Show {Math.min(PAGE_STEP, remainingCount)} more ({remainingCount} left)
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {selectMode && (
          <div className="child-bulk-bar" role="region" aria-label="Bulk selection actions">
            <div className="child-bulk-bar-top">
              <span className="mono tabular" style={{ fontSize: 11.5, fontWeight: 600 }}>
                {selectedPaths.size} selected
              </span>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--ink-3)' }}>
                Shift+Click range
              </span>
            </div>
            <div className="child-bulk-bar-actions">
              <UiButton
                size="sm"
                disabled={selectedPaths.size === 0}
                onClick={() => setBulkMoveOpen(true)}
              >
                <IconFolderMove size={12} />
                <span>Move</span>
              </UiButton>
              <UiButton
                size="sm"
                variant="danger"
                disabled={selectedPaths.size === 0}
                onClick={handleBulkTrash}
              >
                <IconTrash size={12} />
                <span>Trash ({selectedPaths.size})</span>
              </UiButton>
              <UiButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSelectMode(false);
                  setSelectedPaths(new Set());
                  setLastCheckedIdx(null);
                }}
              >
                Cancel
              </UiButton>
            </div>
          </div>
        )}
      </aside>

      {auth.is_owner && (
        <>
          <CreateNoteDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            defaultFolder={defaultNewFolder}
            defaultTreePath={defaultNewTreePath}
          />
          {renameTarget && (
            <RenameNoteDialog
              open={Boolean(renameTarget)}
              onOpenChange={(v) => {
                if (!v) setRenameTarget(null);
              }}
              slug={renameTarget.slug}
              currentRelPath={renameTarget.relPath}
              currentTitle={renameTarget.title}
              onRenamed={(res) => {
                if (activeSlug === renameTarget.slug && res.slug !== renameTarget.slug) {
                  navigate(`/n/${encodeURIComponent(res.slug)}`, { replace: true });
                }
              }}
            />
          )}
          {moveSingleTarget && (
            <MoveNoteDialog
              open={Boolean(moveSingleTarget)}
              onOpenChange={(v) => {
                if (!v) setMoveSingleTarget(null);
              }}
              mode="single"
              singleTarget={{
                slug: moveSingleTarget.slug,
                relPath: moveSingleTarget.relPath,
                title: moveSingleTarget.title,
              }}
              onMoved={(res) => {
                if (activeSlug === moveSingleTarget.slug && res.newSlug) {
                  navigate(`/n/${encodeURIComponent(res.newSlug)}`, { replace: true });
                }
              }}
            />
          )}
          <MoveNoteDialog
            open={bulkMoveOpen}
            onOpenChange={setBulkMoveOpen}
            mode="bulk"
            bulkPaths={Array.from(selectedPaths)}
            onMoved={() => {
              setSelectedPaths(new Set());
              setSelectMode(false);
            }}
          />
          {trashTarget && (
            <TrashNoteDialog
              open={Boolean(trashTarget)}
              onOpenChange={(v) => {
                if (!v) setTrashTarget(null);
              }}
              title={trashTarget.title}
              relPath={trashTarget.relPath}
              backlinkCount={trashTarget.backlinkCount}
              onConfirm={handleSingleTrash}
            />
          )}
        </>
      )}
    </>
  );
}
