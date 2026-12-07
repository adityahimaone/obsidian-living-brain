import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { colorForDomain, formatBytes, formatRelativeTime } from '@/lib/format';
import { Link, useRouter } from '@/lib/router';
import type { FolderFileItem, FolderNode, NoteDetail, NoteSummary } from '@/types/brain';
import {
  CreateNoteDialog,
  MoveNoteDialog,
  RenameNoteDialog,
  TrashNoteDialog,
} from '@/components/NoteActionModals';
import {
  FolderContextMenu,
  makeFolderTarget,
  type FolderContextTarget,
} from '@/components/FolderContextMenu';
import { MillerColumnsSkeleton, ShimmerBlock } from '@/components/Skeletons';
import { UiButton, UiSelect, UiTooltip, type UiSelectOption } from '@/components/ui';
import {
  IconArrowLeft,
  IconArrowRight,
  IconCanvas,
  IconChevronRight,
  IconClean,
  IconClock,
  IconColumns,
  IconEdit,
  IconExternal,
  IconFile,
  IconFolder,
  IconFolderMove,
  IconFolderOpen,
  IconGlobe,
  IconLock,
  IconPlus,
  IconRename,
  IconTrash,
  IconX,
} from '@/components/Icons';

type ColumnSort = 'name-asc' | 'name-desc' | 'updated' | 'words' | 'backlinks';

const MILLER_SORT_OPTIONS: ReadonlyArray<UiSelectOption<ColumnSort>> = [
  { value: 'name-asc', label: 'Name ↑' },
  { value: 'name-desc', label: 'Name ↓' },
  { value: 'updated', label: 'Updated' },
  { value: 'words', label: 'Words' },
  { value: 'backlinks', label: 'Links' },
];

type ColumnEntry =
  | { kind: 'folder'; key: string; folder: FolderNode }
  | { kind: 'file'; key: string; file: FolderFileItem };

interface HistorySnapshot {
  folderTrail: string[];
  selectedFile: FolderFileItem | null;
}

function findFolderByPath(roots: FolderNode[], path: string): FolderNode | null {
  for (const r of roots) {
    if (r.path === path) return r;
    if (path.startsWith(`${r.path}/`)) {
      const hit = findFolderByPath(r.folders, path);
      if (hit) return hit;
    }
  }
  return null;
}

function sortColumnEntries(
  subfolders: FolderNode[],
  files: FolderFileItem[],
  sort: ColumnSort,
): ColumnEntry[] {
  const cmpName = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

  const sortedFolders = [...subfolders].sort((a, b) =>
    sort === 'name-desc' ? cmpName(b.name, a.name) : cmpName(a.name, b.name),
  );

  const sortedFiles = [...files].sort((a, b) => {
    switch (sort) {
      case 'name-desc':
        return cmpName(b.title, a.title);
      case 'words':
        return (b.word_count ?? 0) - (a.word_count ?? 0) || cmpName(a.title, b.title);
      case 'backlinks':
        return (b.backlink_count ?? 0) - (a.backlink_count ?? 0) || cmpName(a.title, b.title);
      case 'updated': {
        const ta = a.updated_at ? Date.parse(a.updated_at) : 0;
        const tb = b.updated_at ? Date.parse(b.updated_at) : 0;
        return tb - ta || cmpName(a.title, b.title);
      }
      case 'name-asc':
      default:
        return cmpName(a.title, b.title);
    }
  });

  return [
    ...sortedFolders.map((folder) => ({
      kind: 'folder' as const,
      key: `dir:${folder.path}`,
      folder,
    })),
    ...sortedFiles.map((file) => ({
      kind: 'file' as const,
      key: `file:${file.rel_path || file.slug}`,
      file,
    })),
  ];
}

export default function MillerBrowserPage() {
  const {
    auth,
    folders,
    foldersLoading,
    recentNotes,
    trashCount,
    setTrashCount,
    optimisticRemove,
    dataVersion,
    pushToast,
    dismissToast,
    bumpDataVersion,
    refreshTrashCount,
  } = useBrain();
  const { navigate } = useRouter();

  // Path stack: e.g. ['CPNS-2026', 'CPNS-2026/04-Mock-Exams']
  const [folderTrail, setFolderTrail] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<FolderFileItem | null>(null);
  const [activeColIdx, setActiveColIdx] = useState<number>(0);
  const [colFocusIndices, setColFocusIndices] = useState<Record<number, number>>({ 0: 0 });
  const [colSorts, setColSorts] = useState<Record<string, ColumnSort>>({});
  const [quickFilter, setQuickFilter] = useState('');

  // History navigation (← →)
  const [history, setHistory] = useState<HistorySnapshot[]>([
    { folderTrail: [], selectedFile: null },
  ]);
  const [historyIdx, setHistoryIdx] = useState<number>(0);

  // Recents strip in Column 1 (synced with BrainContext for 0 ms optimistic pruning)
  const recents = recentNotes.slice(0, 8);

  // Live preview of selected note
  const [previewNote, setPreviewNote] = useState<NoteDetail | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // CRUD modals & folder context menu
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FolderFileItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<FolderFileItem | null>(null);
  const [trashTarget, setTrashTarget] = useState<FolderFileItem | null>(null);
  const [folderMenuTarget, setFolderMenuTarget] = useState<FolderContextTarget | null>(null);

  const openFolderContextMenu = (folder: FolderNode, e: React.MouseEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();
    setFolderMenuTarget(makeFolderTarget(folder, e));
  };

  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = 'Miller Columns Explorer — Living Brain';
  }, []);

  useEffect(() => {
    if (!selectedFile || selectedFile.kind !== 'note') {
      setPreviewNote(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    brainApi
      .getNote(selectedFile.slug)
      .then((detail) => {
        if (!cancelled) setPreviewNote(detail);
      })
      .catch(() => {
        if (!cancelled) setPreviewNote(null);
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFile, dataVersion]);

  const commitNavigation = useCallback(
    (nextTrail: string[], nextFile: FolderFileItem | null, nextActiveCol: number) => {
      setFolderTrail(nextTrail);
      setSelectedFile(nextFile);
      setActiveColIdx(nextActiveCol);
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIdx + 1);
        return [...sliced, { folderTrail: nextTrail, selectedFile: nextFile }];
      });
      setHistoryIdx((idx) => idx + 1);
    },
    [historyIdx],
  );

  const canGoBack = historyIdx > 0;
  const canGoForward = historyIdx < history.length - 1;

  const goBack = () => {
    if (!canGoBack) return;
    const snap = history[historyIdx - 1];
    setHistoryIdx((i) => i - 1);
    setFolderTrail(snap.folderTrail);
    setSelectedFile(snap.selectedFile);
    setActiveColIdx(snap.folderTrail.length);
  };

  const goForward = () => {
    if (!canGoForward) return;
    const snap = history[historyIdx + 1];
    setHistoryIdx((i) => i + 1);
    setFolderTrail(snap.folderTrail);
    setSelectedFile(snap.selectedFile);
    setActiveColIdx(snap.folderTrail.length);
  };

  // Build horizontal column descriptors from folderTrail
  const columns = useMemo(() => {
    const roots = folders?.folders ?? [];
    const rootFiles = folders?.root_files ?? [];
    const q = quickFilter.trim().toLowerCase();

    const cols: Array<{
      id: string;
      depth: number;
      title: string;
      path: string;
      sort: ColumnSort;
      entries: ColumnEntry[];
    }> = [];

    const rootSort = colSorts['__root'] ?? 'name-asc';
    const rootEntries = sortColumnEntries(roots, rootFiles, rootSort).filter((e) => {
      if (!q) return true;
      return e.kind === 'folder'
        ? e.folder.name.toLowerCase().includes(q)
        : e.file.title.toLowerCase().includes(q) || e.file.name.toLowerCase().includes(q);
    });

    cols.push({
      id: '__root',
      depth: 0,
      title: 'Obsidian',
      path: '',
      sort: rootSort,
      entries: rootEntries,
    });

    for (let i = 0; i < folderTrail.length; i++) {
      const p = folderTrail[i];
      const node = findFolderByPath(roots, p);
      if (!node) break;
      const sort = colSorts[node.path] ?? 'name-asc';
      const entries = sortColumnEntries(node.folders, node.files, sort).filter((e) => {
        if (!q) return true;
        return e.kind === 'folder'
          ? e.folder.name.toLowerCase().includes(q)
          : e.file.title.toLowerCase().includes(q) || e.file.name.toLowerCase().includes(q);
      });
      cols.push({
        id: node.path,
        depth: i + 1,
        title: node.name,
        path: node.path,
        sort,
        entries,
      });
    }

    return cols;
  }, [folders, folderTrail, colSorts, quickFilter]);

  // Smooth horizontal scroll when deeper columns or preview open
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    window.requestAnimationFrame(() => {
      el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' });
    });
  }, [columns.length, selectedFile?.rel_path]);

  const selectEntryInColumn = useCallback(
    (colDepth: number, entry: ColumnEntry, rowIdx: number) => {
      setColFocusIndices((prev) => ({ ...prev, [colDepth]: rowIdx }));
      if (entry.kind === 'folder') {
        const nextTrail = [...folderTrail.slice(0, colDepth), entry.folder.path];
        commitNavigation(nextTrail, null, colDepth + 1);
        setColFocusIndices((prev) => ({ ...prev, [colDepth + 1]: 0 }));
      } else {
        const nextTrail = folderTrail.slice(0, colDepth);
        commitNavigation(nextTrail, entry.file, colDepth);
      }
    },
    [folderTrail, commitNavigation],
  );

  const jumpToRecent = (note: NoteSummary) => {
    const parts = note.rel_path.split('/').filter(Boolean);
    const trail: string[] = [];
    for (let i = 0; i < parts.length - 1; i++) {
      trail.push(parts.slice(0, i + 1).join('/'));
    }
    const fileItem: FolderFileItem = {
      kind: 'note',
      id: note.id,
      slug: note.slug,
      title: note.title,
      name: parts[parts.length - 1] || `${note.slug}.md`,
      rel_path: note.rel_path,
      tree_path: note.tree_path,
      security_zone: note.security_zone,
      excerpt: note.excerpt,
      word_count: note.word_count,
      backlink_count: note.backlink_count,
      size_bytes: note.size_bytes,
      updated_at: note.updated_at,
    };
    commitNavigation(trail, fileItem, trail.length);
  };

  // Full keyboard ←/→/↑/↓/Enter/e traversal
  const handleTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const activeEl = document.activeElement;
    if (
      activeEl &&
      (activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT')
    ) {
      return;
    }
    const col = columns[activeColIdx];
    if (!col) return;
    const currentRow = colFocusIndices[activeColIdx] ?? 0;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (col.entries.length === 0) return;
      const nextIdx = Math.min(col.entries.length - 1, currentRow + 1);
      const entry = col.entries[nextIdx];
      setColFocusIndices((prev) => ({ ...prev, [activeColIdx]: nextIdx }));
      if (entry && entry.kind === 'file') {
        setSelectedFile(entry.file);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (col.entries.length === 0) return;
      const nextIdx = Math.max(0, currentRow - 1);
      const entry = col.entries[nextIdx];
      setColFocusIndices((prev) => ({ ...prev, [activeColIdx]: nextIdx }));
      if (entry && entry.kind === 'file') {
        setSelectedFile(entry.file);
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const entry = col.entries[currentRow];
      if (!entry) return;
      if (entry.kind === 'folder') {
        selectEntryInColumn(col.depth, entry, currentRow);
      } else {
        setSelectedFile(entry.file);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (activeColIdx > 0) {
        const prevDepth = activeColIdx - 1;
        setActiveColIdx(prevDepth);
        setSelectedFile(null);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = col.entries[currentRow];
      if (!entry) return;
      if (entry.kind === 'folder') {
        selectEntryInColumn(col.depth, entry, currentRow);
      } else if (entry.file.kind === 'canvas') {
        navigate(`/canvas/${encodeURIComponent(entry.file.slug)}`);
      } else {
        navigate(`/n/${encodeURIComponent(entry.file.slug)}`);
      }
    } else if (e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (selectedFile && selectedFile.kind === 'note' && auth.is_owner) {
        e.preventDefault();
        navigate(`/n/${encodeURIComponent(selectedFile.slug)}?edit=1`);
      }
    }
  };

  const currentFolderPath = folderTrail[folderTrail.length - 1] ?? '';

  const handleTrashSelected = () => {
    if (!trashTarget) return;
    const target = trashTarget;
    const itemTitle = target.title;
    const wasSelected = selectedFile?.rel_path === target.rel_path;
    const prevPreview = previewNote;

    // 0 ms optimistic delete: dismiss dialog, prune BrainContext & preview immediately
    setTrashTarget(null);
    if (wasSelected) {
      setSelectedFile(null);
      setPreviewNote(null);
    }
    const rollback = optimisticRemove({ paths: [target.rel_path] });

    const trashPromise = brainApi.trashNote(target.slug, 'manual');
    const toastId = pushToast({
      kind: 'info',
      title: 'Moved to Trash',
      detail: `${itemTitle} (recoverable for 30 days).`,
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
              detail: err instanceof Error ? err.message : 'Unable to restore note',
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
        if (wasSelected) {
          setSelectedFile(target);
          setPreviewNote(prevPreview);
        }
        dismissToast(toastId);
        pushToast({
          kind: 'error',
          title: 'Trash failed',
          detail: err instanceof Error ? err.message : 'Unable to trash note — restored.',
        });
      });
  };

  const quickAccessFolders = useMemo(() => {
    const roots = folders?.folders ?? [];
    return [...roots].sort((a, b) => b.file_count - a.file_count).slice(0, 4);
  }, [folders]);

  return (
    <div className="stage-page miller-page" data-view="miller-columns">
      <div className="stage-toolbar miller-toolbar">
        <div className="miller-nav-left">
          <div className="miller-history-group">
            <UiTooltip label="Back in folder history">
              <UiButton
                size="icon"
                disabled={!canGoBack}
                onClick={goBack}
                aria-label="Back in folder history"
              >
                <IconArrowLeft size={14} />
              </UiButton>
            </UiTooltip>
            <UiTooltip label="Forward in folder history">
              <UiButton
                size="icon"
                disabled={!canGoForward}
                onClick={goForward}
                aria-label="Forward in folder history"
              >
                <IconArrowRight size={14} />
              </UiButton>
            </UiTooltip>
          </div>

          <nav className="miller-breadcrumbs" aria-label="Vault directory path">
            <button
              type="button"
              className={`miller-crumb ${folderTrail.length === 0 && !selectedFile ? 'active' : ''}`}
              onClick={() => commitNavigation([], null, 0)}
            >
              <IconColumns size={13} />
              <span>Obsidian</span>
            </button>
            {folderTrail.map((path, idx) => {
              const name = path.split('/').pop() || path;
              const isLast = idx === folderTrail.length - 1 && !selectedFile;
              return (
                <React.Fragment key={path}>
                  <IconChevronRight size={12} className="miller-crumb-sep" />
                  <button
                    type="button"
                    className={`miller-crumb ${isLast ? 'active' : ''}`}
                    onClick={() => commitNavigation(folderTrail.slice(0, idx + 1), null, idx + 1)}
                  >
                    {name}
                  </button>
                </React.Fragment>
              );
            })}
            {selectedFile && (
              <>
                <IconChevronRight size={12} className="miller-crumb-sep" />
                <span className="miller-crumb active mono">{selectedFile.name}</span>
              </>
            )}
          </nav>
        </div>

        <div className="miller-nav-right">
          <div className="sidebar-filter-wrap" style={{ width: 184 }}>
            <input
              type="search"
              className="sidebar-filter-input"
              placeholder="Filter columns..."
              value={quickFilter}
              onChange={(e) => setQuickFilter(e.target.value)}
              aria-label="Filter items in Miller columns"
            />
            {quickFilter && (
              <button
                type="button"
                className="sidebar-filter-clear"
                onClick={() => setQuickFilter('')}
                aria-label="Clear column filter"
              >
                <IconX size={11} />
              </button>
            )}
          </div>

          {auth.is_owner && (
            <UiButton size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <IconPlus size={13} />
              <span>New Note</span>
            </UiButton>
          )}
        </div>
      </div>

      <div
        ref={trackRef}
        className="miller-track"
        tabIndex={0}
        onKeyDown={handleTrackKeyDown}
        aria-label="Miller Columns Browser"
      >
        {foldersLoading && !folders ? (
          <MillerColumnsSkeleton columns={3} />
        ) : (
          <>
            {columns.map((col, colIndex) => {
              const isColActive = activeColIdx === colIndex;
              const selectedChildFolderPath = folderTrail[colIndex] ?? null;

              return (
                <section
                  key={col.id}
                  className={`miller-col ${isColActive ? 'is-active' : ''}`}
                  aria-label={`${col.title} column`}
                  onClick={() => setActiveColIdx(colIndex)}
                >
                  <div className="miller-col-head">
                    <div className="miller-col-title-wrap">
                      <span className="miller-col-title" title={col.path || 'Obsidian Vault'}>
                        {col.title}
                      </span>
                      <span className="miller-col-count mono tabular">{col.entries.length}</span>
                    </div>
                    <UiSelect<ColumnSort>
                      size="sm"
                      className="miller-col-sort"
                      value={col.sort}
                      aria-label={`Sort ${col.title}`}
                      align="end"
                      options={MILLER_SORT_OPTIONS}
                      onValueChange={(nextSort) =>
                        setColSorts((prev) => ({
                          ...prev,
                          [col.id]: nextSort,
                        }))
                      }
                    />
                  </div>

                  <div className="miller-col-scroll">
                    {colIndex === 0 && !quickFilter && (
                      <>
                        <div className="miller-section-block">
                          <div className="miller-section-label">Quick Access</div>
                          <div className="miller-quick-chips">
                            {quickAccessFolders.map((qf) => (
                              <button
                                key={qf.path}
                                type="button"
                                className={`miller-quick-pill ${
                                  folderTrail[0] === qf.path ? 'active' : ''
                                }`}
                                data-folder-path={qf.path}
                                title={`${qf.path} — Right-click or double-click for actions`}
                                onClick={() => commitNavigation([qf.path], null, 1)}
                                onContextMenu={(e) => openFolderContextMenu(qf, e)}
                                onDoubleClick={(e) => openFolderContextMenu(qf, e)}
                              >
                                <IconFolder size={11} />
                                <span>{qf.name}</span>
                                <span className="mono tabular">{qf.file_count}</span>
                              </button>
                            ))}
                            {auth.is_owner && (
                              <Link to="/studio/hygiene" className="miller-quick-pill">
                                <IconClean size={11} />
                                <span>Hygiene</span>
                                <span className="mono tabular">{trashCount}</span>
                              </Link>
                            )}
                          </div>
                        </div>

                        {recents.length > 0 && (
                          <div className="miller-section-block">
                            <div className="miller-section-label">
                              <IconClock size={11} />
                              <span>Recents</span>
                            </div>
                            {recents.slice(0, 5).map((r) => (
                              <button
                                key={`rec-${r.slug}`}
                                type="button"
                                className={`miller-row ${
                                  selectedFile?.slug === r.slug ? 'selected' : ''
                                }`}
                                onClick={() => jumpToRecent(r)}
                              >
                                <IconFile size={12} className="miller-row-icon" />
                                <span className="miller-row-label">{r.title}</span>
                                <span className="miller-row-meta mono tabular">
                                  {formatRelativeTime(r.updated_at)}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="miller-section-label" style={{ padding: '8px 10px 4px' }}>
                          Vault Folders ({col.entries.length})
                        </div>
                      </>
                    )}

                    {col.entries.length === 0 ? (
                      <div className="miller-col-empty">Empty folder</div>
                    ) : (
                      col.entries.map((entry, idx) => {
                        const isSelected =
                          entry.kind === 'folder'
                            ? selectedChildFolderPath === entry.folder.path
                            : selectedFile?.rel_path === entry.file.rel_path;
                        const isFocused =
                          isColActive && (colFocusIndices[colIndex] ?? -1) === idx;

                        if (entry.kind === 'folder') {
                          return (
                            <button
                              key={entry.key}
                              type="button"
                              className={`miller-row ${isSelected ? 'selected' : ''} ${
                                isFocused ? 'focused' : ''
                              }`}
                              data-folder-path={entry.folder.path}
                              onClick={() => selectEntryInColumn(col.depth, entry, idx)}
                              onContextMenu={(e) => openFolderContextMenu(entry.folder, e)}
                              onDoubleClick={(e) => openFolderContextMenu(entry.folder, e)}
                            >
                              <span className="miller-row-icon">
                                {isSelected ? <IconFolderOpen size={13} /> : <IconFolder size={13} />}
                              </span>
                              <span
                                className="miller-row-label"
                                title={`${entry.folder.path} — Right-click or double-click for actions`}
                              >
                                {entry.folder.name}
                              </span>
                              <span className="miller-row-meta mono tabular">
                                {entry.folder.file_count}
                              </span>
                              <IconChevronRight size={11} className="miller-row-arrow" />
                            </button>
                          );
                        }

                        const f = entry.file;
                        return (
                          <div
                            key={entry.key}
                            role="button"
                            tabIndex={0}
                            className={`miller-row miller-file-row ${isSelected ? 'selected' : ''} ${
                              isFocused ? 'focused' : ''
                            }`}
                            onClick={() => selectEntryInColumn(col.depth, entry, idx)}
                            onDoubleClick={() => {
                              if (f.kind === 'canvas') {
                                navigate(`/canvas/${encodeURIComponent(f.slug)}`);
                              } else {
                                navigate(`/n/${encodeURIComponent(f.slug)}`);
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.stopPropagation();
                                if (f.kind === 'canvas') {
                                  navigate(`/canvas/${encodeURIComponent(f.slug)}`);
                                } else {
                                  navigate(`/n/${encodeURIComponent(f.slug)}`);
                                }
                              }
                            }}
                          >
                            <span className="miller-row-icon">
                              {f.kind === 'canvas' ? <IconCanvas size={12} /> : <IconFile size={12} />}
                            </span>
                            <div className="miller-row-body">
                              <div className="miller-row-label" title={f.rel_path}>
                                {f.kind === 'canvas' ? f.name : f.title}
                              </div>
                              {f.kind === 'note' && (
                                <div className="miller-row-sub mono tabular">
                                  <span>{f.word_count ?? 0}w</span>
                                  {(f.backlink_count ?? 0) > 0 && <span>↔ {f.backlink_count}</span>}
                                  {f.updated_at && <span>{formatRelativeTime(f.updated_at)}</span>}
                                </div>
                              )}
                            </div>

                            {auth.is_owner && f.kind === 'note' && (
                              <div
                                className="miller-row-hover-actions"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  className="child-row-act-btn"
                                  title="Rename"
                                  aria-label={`Rename ${f.title}`}
                                  onClick={() => setRenameTarget(f)}
                                >
                                  <IconRename size={11} />
                                </button>
                                <button
                                  type="button"
                                  className="child-row-act-btn is-danger"
                                  title="Move to Trash"
                                  aria-label={`Trash ${f.title}`}
                                  onClick={() => setTrashTarget(f)}
                                >
                                  <IconTrash size={11} />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              );
            })}

            {selectedFile && (
              <section className="miller-preview-col" aria-label="Selected file preview">
                <div className="miller-preview-head">
                  <div style={{ minWidth: 0 }}>
                    <div className="miller-preview-path mono" title={selectedFile.rel_path}>
                      {selectedFile.rel_path}
                    </div>
                    <h2 className="miller-preview-title serif">
                      {previewNote?.title || selectedFile.title}
                    </h2>
                  </div>

                  <div className="miller-preview-actions">
                    <UiButton
                      size="sm"
                      variant="primary"
                      onClick={() =>
                        navigate(
                          selectedFile.kind === 'canvas'
                            ? `/canvas/${encodeURIComponent(selectedFile.slug)}`
                            : `/n/${encodeURIComponent(selectedFile.slug)}`,
                        )
                      }
                    >
                      <IconExternal size={12} />
                      <span>Open</span>
                    </UiButton>
                    {auth.is_owner && selectedFile.kind === 'note' && (
                      <>
                        <UiButton
                          size="sm"
                          onClick={() =>
                            navigate(`/n/${encodeURIComponent(selectedFile.slug)}?edit=1`)
                          }
                        >
                          <IconEdit size={12} />
                          <span>Edit</span>
                        </UiButton>
                        <UiButton
                          size="sm"
                          onClick={() => setRenameTarget(selectedFile)}
                          title="Rename note"
                        >
                          <IconRename size={12} />
                        </UiButton>
                        <UiButton
                          size="sm"
                          onClick={() => setMoveTarget(selectedFile)}
                          title="Move note"
                        >
                          <IconFolderMove size={12} />
                        </UiButton>
                        <UiButton
                          size="sm"
                          variant="danger"
                          onClick={() => setTrashTarget(selectedFile)}
                          title="Move to Trash"
                        >
                          <IconTrash size={12} />
                        </UiButton>
                      </>
                    )}
                  </div>
                </div>

                <div className="miller-preview-meta">
                  <span
                    className={`pill ${
                      selectedFile.security_zone === 'public' ? 'pill-public' : 'pill-private'
                    }`}
                  >
                    {selectedFile.security_zone === 'public' ? (
                      <IconGlobe size={11} />
                    ) : (
                      <IconLock size={11} />
                    )}
                    {selectedFile.security_zone}
                  </span>
                  {(previewNote?.tree_path || selectedFile.tree_path) && (
                    <span className="pill">
                      <span
                        className="domain-dot"
                        style={{
                          background: colorForDomain(
                            previewNote?.tree_path || selectedFile.tree_path,
                          ),
                        }}
                      />
                      {previewNote?.tree_path || selectedFile.tree_path}
                    </span>
                  )}
                  <span className="pill tabular">
                    {previewNote?.word_count ?? selectedFile.word_count ?? 0} words
                  </span>
                  {selectedFile.size_bytes != null && (
                    <span className="pill tabular">{formatBytes(selectedFile.size_bytes)}</span>
                  )}
                  <span className="pill tabular">
                    ↔ {previewNote?.backlinks.length ?? selectedFile.backlink_count ?? 0} backlinks
                  </span>
                  {(previewNote?.updated_at || selectedFile.updated_at) && (
                    <span className="pill tabular">
                      {formatRelativeTime(previewNote?.updated_at || selectedFile.updated_at)}
                    </span>
                  )}
                </div>

                <div className="miller-preview-body">
                  {selectedFile.kind === 'canvas' ? (
                    <div className="miller-canvas-card">
                      <IconCanvas size={24} />
                      <div style={{ fontWeight: 600, marginTop: 8 }}>{selectedFile.name}</div>
                      <p style={{ color: 'var(--ink-2)', fontSize: 13, margin: '6px 0 14px' }}>
                        Obsidian JSON Canvas 1.0 document. Open the interactive viewer to pan, zoom,
                        and inspect linked notes.
                      </p>
                      <UiButton
                        variant="primary"
                        onClick={() => navigate(`/canvas/${encodeURIComponent(selectedFile.slug)}`)}
                      >
                        Open Canvas Viewer
                      </UiButton>
                    </div>
                  ) : previewLoading ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <ShimmerBlock height={16} width="55%" />
                      <ShimmerBlock height={12} width="92%" />
                      <ShimmerBlock height={12} width="84%" />
                      <ShimmerBlock height={12} width="76%" />
                    </div>
                  ) : previewNote?.rendered_html ? (
                    <div
                      className="ofm-prose miller-preview-prose"
                      dangerouslySetInnerHTML={{ __html: previewNote.rendered_html }}
                    />
                  ) : (
                    <div style={{ color: 'var(--ink-3)', fontSize: 13 }}>
                      {selectedFile.excerpt || 'No preview available for this note.'}
                    </div>
                  )}
                </div>
              </section>
            )}
          </>
        )}
      </div>

      <div className="miller-statusbar mono">
        <span>
          <kbd className="kbd">←</kbd> <kbd className="kbd">→</kbd> Columns ·{' '}
          <kbd className="kbd">↑</kbd> <kbd className="kbd">↓</kbd> Select ·{' '}
          <kbd className="kbd">Enter</kbd> Open · <kbd className="kbd">E</kbd> Edit ·{' '}
          Right-click / 2×Click folder for actions
        </span>
        <span className="tabular">
          {folders ? `${folders.total_notes.toLocaleString()} notes · ${folders.total_canvases} canvases` : ''}
        </span>
      </div>

      <FolderContextMenu
        target={folderMenuTarget}
        onClose={() => setFolderMenuTarget(null)}
        onOpenFolder={(folderPath) => {
          const parts = folderPath.split('/').filter(Boolean);
          const trail: string[] = [];
          for (let i = 0; i < parts.length; i++) {
            trail.push(parts.slice(0, i + 1).join('/'));
          }
          commitNavigation(trail, null, trail.length);
        }}
        onFolderRenamed={(oldPath, newPath) => {
          setFolderTrail((prev) =>
            prev.map((seg) => {
              if (seg === oldPath) return newPath;
              if (seg.startsWith(`${oldPath}/`)) return `${newPath}${seg.slice(oldPath.length)}`;
              return seg;
            }),
          );
          if (selectedFile && selectedFile.rel_path.startsWith(`${oldPath}/`)) {
            setSelectedFile(null);
            setPreviewNote(null);
          }
        }}
        onFolderTrashed={(trashedPath) => {
          setFolderTrail((prev) => {
            const next = prev.filter(
              (seg) => seg !== trashedPath && !seg.startsWith(`${trashedPath}/`),
            );
            setActiveColIdx(next.length);
            return next;
          });
          if (selectedFile && selectedFile.rel_path.startsWith(`${trashedPath}/`)) {
            setSelectedFile(null);
            setPreviewNote(null);
          }
        }}
      />

      {auth.is_owner && (
        <>
          <CreateNoteDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            defaultFolder={currentFolderPath || '00-Inbox'}
          />
          {renameTarget && (
            <RenameNoteDialog
              open={Boolean(renameTarget)}
              onOpenChange={(v) => {
                if (!v) setRenameTarget(null);
              }}
              slug={renameTarget.slug}
              currentRelPath={renameTarget.rel_path}
              currentTitle={renameTarget.title}
              onRenamed={() => setSelectedFile(null)}
            />
          )}
          {moveTarget && (
            <MoveNoteDialog
              open={Boolean(moveTarget)}
              onOpenChange={(v) => {
                if (!v) setMoveTarget(null);
              }}
              mode="single"
              singleTarget={{
                slug: moveTarget.slug,
                relPath: moveTarget.rel_path,
                title: moveTarget.title,
              }}
              onMoved={() => setSelectedFile(null)}
            />
          )}
          {trashTarget && (
            <TrashNoteDialog
              open={Boolean(trashTarget)}
              onOpenChange={(v) => {
                if (!v) setTrashTarget(null);
              }}
              title={trashTarget.title}
              relPath={trashTarget.rel_path}
              backlinkCount={trashTarget.backlink_count ?? 0}
              onConfirm={handleTrashSelected}
            />
          )}
        </>
      )}
    </div>
  );
}
