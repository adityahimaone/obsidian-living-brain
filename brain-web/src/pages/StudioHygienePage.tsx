import { useCallback, useEffect, useMemo, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { formatBytes, formatRelativeTime, formatShortDate } from '@/lib/format';
import { useRouter } from '@/lib/router';
import type {
  HygieneCandidate,
  HygieneDuplicateGroup,
  HygienePreviewResponse,
  HygieneScanReport,
  TrashedItem,
} from '@/types/brain';
import {
  HygieneScanProgress,
  ShimmerBlock,
  StudioListSkeleton,
} from '@/components/Skeletons';
import {
  UiAlertDialog,
  UiAlertDialogBackdrop,
  UiAlertDialogClose,
  UiAlertDialogContent,
  UiAlertDialogDescription,
  UiAlertDialogTitle,
  UiButton,
  UiCheckbox,
  UiCollapsible,
  UiCollapsiblePanel,
  UiCollapsibleTrigger,
  UiSwitch,
  UiTabs,
  UiTabsList,
  UiTabsPanel,
  UiTabsTab,
} from '@/components/ui';
import {
  IconAlert,
  IconCheck,
  IconChevronDown,
  IconClean,
  IconEye,
  IconLoader,
  IconRefresh,
  IconSpark,
  IconTrash,
  IconUndo,
  IconX,
} from '@/components/Icons';

interface PreviewRequest {
  candidate: HygieneCandidate;
  keepPeerPath?: string;
}

function isSafeToPrecheck(c: HygieneCandidate): boolean {
  if (c.recommended_keep) return false;
  if (c.backlink_count > 0 || c.has_backlinks_warning) return false;
  if (c.word_count >= 150 && c.duplicate_kind !== 'exact_hash') return false;
  return Boolean(c.default_checked);
}

function allTrashableCandidates(report: HygieneScanReport | null): HygieneCandidate[] {
  if (!report) return [];
  const dupCopies = report.duplicates.flatMap((g) =>
    g.items.filter((i) => !i.recommended_keep && i.path !== g.keep_path),
  );
  return [
    ...report.sync_conflicts,
    ...report.empty_untitled,
    ...dupCopies,
    ...report.stale_orphans,
  ];
}

function seedCheckedPaths(report: HygieneScanReport): Set<string> {
  const next = new Set<string>();
  for (const c of allTrashableCandidates(report)) {
    if (isSafeToPrecheck(c)) {
      next.add(c.path);
    }
  }
  return next;
}

function removePathsFromReport(report: HygieneScanReport, removed: Set<string>): HygieneScanReport {
  const sync_conflicts = report.sync_conflicts.filter((c) => !removed.has(c.path));
  const empty_untitled = report.empty_untitled.filter((c) => !removed.has(c.path));
  const stale_orphans = report.stale_orphans.filter((c) => !removed.has(c.path));
  const duplicates = report.duplicates
    .map((g) => ({
      ...g,
      items: g.items.filter((i) => !removed.has(i.path)),
    }))
    .filter((g) => g.items.length >= 2);

  const dupRedundant = duplicates.flatMap((g) =>
    g.items.filter((i) => !i.recommended_keep && i.path !== g.keep_path),
  );
  const all = [...sync_conflicts, ...empty_untitled, ...dupRedundant, ...stale_orphans];
  return {
    ...report,
    sync_conflicts,
    empty_untitled,
    duplicates,
    stale_orphans,
    summary: {
      total_candidates: all.length,
      default_checked_count: all.filter(isSafeToPrecheck).length,
      reclaimable_bytes: all.reduce((sum, c) => sum + (c.size_bytes || 0), 0),
      sync_conflicts_count: sync_conflicts.length,
      empty_untitled_count: empty_untitled.length,
      duplicates_groups_count: duplicates.length,
      duplicates_redundant_count: dupRedundant.length,
      stale_orphans_count: stale_orphans.length,
    },
  };
}

export default function StudioHygienePage() {
  const {
    auth,
    dataVersion,
    pushToast,
    dismissToast,
    bumpDataVersion,
    refreshTrashCount,
    setTrashCount,
    optimisticRemove,
  } = useBrain();
  const { search } = useRouter();

  const initialTab = new URLSearchParams(search).get('tab') === 'trash' ? 'trash' : 'scanner';
  const [activeTab, setActiveTab] = useState<'scanner' | 'trash'>(initialTab);

  // Scanner state
  const [includeJev, setIncludeJev] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [report, setReport] = useState<HygieneScanReport | null>(null);
  const [checkedPaths, setCheckedPaths] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkPendingCount, setBulkPendingCount] = useState(0);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    sync_conflicts: true,
    empty_untitled: true,
    duplicates: true,
    stale_orphans: true,
  });

  // Live Side-by-Side Preview Drawer state
  const [previewReq, setPreviewReq] = useState<PreviewRequest | null>(null);
  const [previewData, setPreviewData] = useState<HygienePreviewResponse | null>(null);
  const [peerPreviewData, setPeerPreviewData] = useState<HygienePreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Trash Bin state
  const [trashItems, setTrashItems] = useState<TrashedItem[]>([]);
  const [trashTotalBytes, setTrashTotalBytes] = useState(0);
  const [trashLoading, setTrashLoading] = useState(true);
  const [busyTrashId, setBusyTrashId] = useState<string | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<TrashedItem | null>(null);
  const [emptyDialogOpen, setEmptyDialogOpen] = useState(false);
  const [emptyBusy, setEmptyBusy] = useState(false);

  useEffect(() => {
    document.title = 'Vault Hygiene & Trash — Living Brain';
  }, []);

  useEffect(() => {
    if (new URLSearchParams(search).get('tab') === 'trash') {
      setActiveTab('trash');
    }
  }, [search]);

  const loadTrash = useCallback(async () => {
    if (!auth.is_owner) {
      setTrashLoading(false);
      return;
    }
    setTrashLoading(true);
    try {
      const res = await brainApi.listTrash();
      setTrashItems(res.items);
      setTrashTotalBytes(res.total_bytes);
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Failed to load Trash Bin',
        detail: err instanceof Error ? err.message : 'Unable to fetch /api/studio/trash',
      });
    } finally {
      setTrashLoading(false);
    }
  }, [auth.is_owner, pushToast]);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash, dataVersion]);

  const handleRunScan = useCallback(
    async (withJev = includeJev) => {
      if (scanning) return;
      setScanning(true);
      setPreviewReq(null);
      try {
        const res = await brainApi.scanVaultHygiene(withJev);
        setReport(res);
        setCheckedPaths(seedCheckedPaths(res));
        pushToast({
          kind: 'info',
          title: 'Vault Hygiene scan complete',
          detail: `${res.summary.total_candidates} candidate${
            res.summary.total_candidates === 1 ? '' : 's'
          } across ${res.scanned_files.toLocaleString()} files.`,
        });
      } catch (err) {
        pushToast({
          kind: 'error',
          title: 'Hygiene scan failed',
          detail: err instanceof Error ? err.message : 'Unable to run vault scan',
        });
      } finally {
        setScanning(false);
      }
    },
    [includeJev, scanning, pushToast],
  );

  // Fetch preview drawer content
  useEffect(() => {
    if (!previewReq) {
      setPreviewData(null);
      setPeerPreviewData(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewData(null);
    setPeerPreviewData(null);

    const reqs: Array<Promise<HygienePreviewResponse | null>> = [
      brainApi.previewHygieneFile(previewReq.candidate.path),
      previewReq.keepPeerPath && previewReq.keepPeerPath !== previewReq.candidate.path
        ? brainApi.previewHygieneFile(previewReq.keepPeerPath).catch(() => null)
        : Promise.resolve(null),
    ];

    Promise.all(reqs)
      .then(([main, peer]) => {
        if (cancelled) return;
        setPreviewData(main);
        setPeerPreviewData(peer);
      })
      .catch((err) => {
        if (cancelled) return;
        setPreviewError(err instanceof Error ? err.message : 'Unable to preview file');
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [previewReq]);

  const candidateByPath = useMemo(() => {
    const map = new Map<string, HygieneCandidate>();
    for (const c of allTrashableCandidates(report)) {
      map.set(c.path, c);
    }
    return map;
  }, [report]);

  const checkedBytes = useMemo(() => {
    let total = 0;
    for (const p of checkedPaths) {
      total += candidateByPath.get(p)?.size_bytes ?? 0;
    }
    return total;
  }, [checkedPaths, candidateByPath]);

  const toggleCandidate = (path: string) => {
    setCheckedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const toggleGroupSelection = (paths: string[]) => {
    if (paths.length === 0) return;
    setCheckedPaths((prev) => {
      const allSelected = paths.every((p) => prev.has(p));
      const next = new Set(prev);
      if (allSelected) {
        for (const p of paths) next.delete(p);
      } else {
        for (const p of paths) next.add(p);
      }
      return next;
    });
  };

  const handleBulkTrash = () => {
    const paths = Array.from(checkedPaths);
    if (paths.length === 0 || bulkBusy) return;

    // 0 ms optimistic prune of scanner report, selection & BrainContext
    const prevReport = report;
    const prevChecked = new Set(checkedPaths);
    const prevPreview = previewReq;
    const pathSet = new Set(paths);

    setBulkBusy(true);
    setBulkPendingCount(paths.length);
    setReport((prev) => (prev ? removePathsFromReport(prev, pathSet) : prev));
    setCheckedPaths(new Set());
    if (previewReq && pathSet.has(previewReq.candidate.path)) {
      setPreviewReq(null);
    }
    const rollback = optimisticRemove({ paths });

    const count = paths.length;
    const bulkPromise = brainApi.bulkTrash(paths, 'hygiene_scanner');
    const toastId = pushToast({
      kind: 'success',
      title: `Moved ${count} item${count === 1 ? '' : 's'} to Trash`,
      detail: 'Synced delete deltas across devices · recoverable for 30 days.',
      action: {
        label: 'Undo',
        onClick: async () => {
          try {
            const res = await bulkPromise;
            const ids = res.trashed_items.map((t) => t.id).filter(Boolean);
            if (ids.length === 0) {
              setActiveTab('trash');
              return;
            }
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
            void loadTrash();
            pushToast({
              kind: 'success',
              title: `Restored ${ids.length} item${ids.length === 1 ? '' : 's'}`,
              detail: 'Returned to active vault.',
            });
          } catch (err) {
            pushToast({
              kind: 'error',
              title: 'Undo failed',
              detail: err instanceof Error ? err.message : 'Unable to restore files',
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
        void loadTrash();
        if (res.failed.length > 0) {
          pushToast({
            kind: 'warn',
            title: `${res.failed.length} file${res.failed.length === 1 ? '' : 's'} failed to trash`,
            detail: res.failed[0]?.error || 'Check vault permissions.',
          });
        }
      })
      .catch((err) => {
        rollback();
        setReport(prevReport);
        setCheckedPaths(prevChecked);
        setPreviewReq(prevPreview);
        dismissToast(toastId);
        pushToast({
          kind: 'error',
          title: 'Bulk trash failed',
          detail: err instanceof Error ? err.message : 'Unable to trash selected files — restored.',
        });
      })
      .finally(() => {
        setBulkBusy(false);
        setBulkPendingCount(0);
      });
  };

  const handleRestore = async (item: TrashedItem) => {
    if (busyTrashId) return;
    setBusyTrashId(item.id);
    try {
      const res = await brainApi.restoreTrashedItem(item.id);
      setTrashItems((prev) => prev.filter((t) => t.id !== item.id));
      setTrashTotalBytes((b) => Math.max(0, b - item.size_bytes));
      bumpDataVersion();
      void refreshTrashCount();
      pushToast({
        kind: 'success',
        title: 'Restored to active vault',
        detail: `${res.restored_rel_path || item.original_rel_path} · synced to devices.`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Restore failed',
        detail: err instanceof Error ? err.message : 'Unable to restore file',
      });
    } finally {
      setBusyTrashId(null);
    }
  };

  const handlePurgeSingle = async () => {
    if (!purgeTarget || busyTrashId) return;
    const item = purgeTarget;
    setBusyTrashId(item.id);
    try {
      await brainApi.purgeTrashedItem(item.id);
      setTrashItems((prev) => prev.filter((t) => t.id !== item.id));
      setTrashTotalBytes((b) => Math.max(0, b - item.size_bytes));
      setPurgeTarget(null);
      bumpDataVersion();
      void refreshTrashCount();
      pushToast({
        kind: 'info',
        title: 'Permanently purged',
        detail: `${item.original_rel_path} removed from _system/_trash/.`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Purge failed',
        detail: err instanceof Error ? err.message : 'Unable to permanently purge item',
      });
    } finally {
      setBusyTrashId(null);
    }
  };

  const handleEmptyTrash = async () => {
    if (emptyBusy) return;
    setEmptyBusy(true);
    try {
      const res = await brainApi.emptyTrash();
      setTrashItems([]);
      setTrashTotalBytes(0);
      setEmptyDialogOpen(false);
      bumpDataVersion();
      void refreshTrashCount();
      pushToast({
        kind: 'success',
        title: `Emptied Trash (${res.purged_count} file${res.purged_count === 1 ? '' : 's'})`,
        detail: `Reclaimed ${formatBytes(res.freed_bytes)} from _system/_trash/.`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Empty Trash failed',
        detail: err instanceof Error ? err.message : 'Unable to empty Trash Bin',
      });
    } finally {
      setEmptyBusy(false);
    }
  };

  if (!auth.is_owner) {
    return (
      <div className="page-wrap">
        <div className="panel empty-state">
          <div className="eyebrow">404 · Not Found</div>
          <h1 className="page-title" style={{ fontSize: 24 }}>
            Route not available
          </h1>
        </div>
      </div>
    );
  }

  const renderCandidateRow = (c: HygieneCandidate, keepPeerPath?: string) => {
    const isKeep = Boolean(c.recommended_keep);
    const isChecked = checkedPaths.has(c.path);
    const isPreviewing = previewReq?.candidate.path === c.path;
    const hasBacklinks = c.backlink_count > 0 || c.has_backlinks_warning;

    return (
      <div
        key={c.path}
        className={`hygiene-row ${isKeep ? 'is-keep' : ''} ${isChecked ? 'is-checked' : ''} ${
          isPreviewing ? 'is-previewing' : ''
        }`}
        onClick={() => setPreviewReq({ candidate: c, keepPeerPath })}
      >
        <div className="hygiene-row-check" onClick={(e) => e.stopPropagation()}>
          {isKeep ? (
            <span className="pill pill-public hygiene-keep-pill" title="Recommended canonical copy">
              KEEP
            </span>
          ) : (
            <UiCheckbox
              className="hygiene-checkbox"
              checked={isChecked}
              onCheckedChange={() => toggleCandidate(c.path)}
              aria-label={`Select ${c.path} for trash`}
            />
          )}
        </div>

        <div className="hygiene-row-main">
          <div className="hygiene-row-top">
            <span className="hygiene-row-title">{c.title}</span>
            {hasBacklinks && (
              <span
                className="pill pill-warn"
                title="Has incoming wikilinks — never pre-checked"
              >
                <IconAlert size={11} />
                <span>
                  ⚠ {c.backlink_count} backlink{c.backlink_count === 1 ? '' : 's'}
                </span>
              </span>
            )}
            {c.duplicate_kind && (
              <span className="pill">
                {c.duplicate_kind === 'exact_hash' ? 'Exact SHA-256' : 'Same Title'}
              </span>
            )}
            {c.jev_trash_prob != null && (
              <span
                className={`pill tabular ${c.jev_trash_prob >= 0.7 ? 'pill-warn' : 'pill-accent'}`}
              >
                <IconSpark size={10} />
                Jev trash {Math.round(c.jev_trash_prob * 100)}%
              </span>
            )}
            {c.jev_keep_value != null && (
              <span className="pill tabular">Keep {c.jev_keep_value.toFixed(1)}/5</span>
            )}
          </div>

          <div className="hygiene-row-path mono">{c.path}</div>

          <div className="hygiene-row-meta mono tabular">
            <span>{c.reason}</span>
            <span>· {formatBytes(c.size_bytes)}</span>
            <span>· {c.word_count}w</span>
            <span>· ↔ {c.backlink_count}</span>
            {c.updated_at && <span>· {formatShortDate(c.updated_at)}</span>}
          </div>
        </div>

        <div className="hygiene-row-actions" onClick={(e) => e.stopPropagation()}>
          <UiButton
            size="sm"
            variant={isPreviewing ? 'primary' : 'ghost'}
            onClick={() => setPreviewReq({ candidate: c, keepPeerPath })}
            aria-label={`Preview ${c.path}`}
          >
            <IconEye size={12} />
            <span>Preview</span>
          </UiButton>
        </div>
      </div>
    );
  };

  const renderCategoryGroup = ({
    id,
    title,
    subtitle,
    items,
  }: {
    id: string;
    title: string;
    subtitle: string;
    items: HygieneCandidate[];
  }) => {
    const selectablePaths = items.map((i) => i.path);
    const selectedInGroup = selectablePaths.filter((p) => checkedPaths.has(p)).length;
    const allSelected = selectablePaths.length > 0 && selectedInGroup === selectablePaths.length;
    const someSelected = selectedInGroup > 0 && !allSelected;
    const isOpen = openGroups[id] ?? true;

    return (
      <UiCollapsible
        key={id}
        open={isOpen}
        onOpenChange={(v) => setOpenGroups((prev) => ({ ...prev, [id]: v }))}
        className="panel hygiene-group"
        data-hygiene-group={id}
      >
        <div className="hygiene-group-head">
          <div className="hygiene-group-left">
            <UiCheckbox
              className="hygiene-checkbox"
              checked={allSelected ? true : someSelected ? 'indeterminate' : false}
              disabled={selectablePaths.length === 0}
              onCheckedChange={() => toggleGroupSelection(selectablePaths)}
              aria-label={`Select all in ${title}`}
            />
            <UiCollapsibleTrigger className="hygiene-group-trigger">
              <IconChevronDown size={14} className="collapsible-chevron" />
              <div style={{ textAlign: 'left' }}>
                <div className="hygiene-group-title">{title}</div>
                <div className="hygiene-group-sub">{subtitle}</div>
              </div>
            </UiCollapsibleTrigger>
          </div>
          <div className="hygiene-group-badges">
            <span className="pill tabular">
              {selectedInGroup}/{items.length} checked
            </span>
          </div>
        </div>

        <UiCollapsiblePanel>
          <div className="hygiene-group-body">
            {items.length === 0 ? (
              <div className="hygiene-group-empty">
                <IconCheck size={14} />
                <span>Clean — zero candidates detected in this category.</span>
              </div>
            ) : (
              items.map((c) => renderCandidateRow(c))
            )}
          </div>
        </UiCollapsiblePanel>
      </UiCollapsible>
    );
  };

  const renderDuplicatesGroup = (groups: HygieneDuplicateGroup[]) => {
    const redundantPaths = groups.flatMap((g) =>
      g.items
        .filter((i) => !i.recommended_keep && i.path !== g.keep_path)
        .map((i) => i.path),
    );
    const selectedInGroup = redundantPaths.filter((p) => checkedPaths.has(p)).length;
    const allSelected = redundantPaths.length > 0 && selectedInGroup === redundantPaths.length;
    const someSelected = selectedInGroup > 0 && !allSelected;
    const isOpen = openGroups.duplicates ?? true;

    return (
      <UiCollapsible
        open={isOpen}
        onOpenChange={(v) => setOpenGroups((prev) => ({ ...prev, duplicates: v }))}
        className="panel hygiene-group"
        data-hygiene-group="duplicates"
      >
        <div className="hygiene-group-head">
          <div className="hygiene-group-left">
            <UiCheckbox
              className="hygiene-checkbox"
              checked={allSelected ? true : someSelected ? 'indeterminate' : false}
              disabled={redundantPaths.length === 0}
              onCheckedChange={() => toggleGroupSelection(redundantPaths)}
              aria-label="Select all redundant duplicates"
            />
            <UiCollapsibleTrigger className="hygiene-group-trigger">
              <IconChevronDown size={14} className="collapsible-chevron" />
              <div style={{ textAlign: 'left' }}>
                <div className="hygiene-group-title">Exact &amp; Same-Title Duplicates</div>
                <div className="hygiene-group-sub">
                  Canonical copy highlighted with KEEP; redundant sibling copies shown side-by-side.
                </div>
              </div>
            </UiCollapsibleTrigger>
          </div>
          <div className="hygiene-group-badges">
            <span className="pill tabular">{groups.length} groups</span>
            <span className="pill tabular">
              {selectedInGroup}/{redundantPaths.length} checked
            </span>
          </div>
        </div>

        <UiCollapsiblePanel>
          <div className="hygiene-group-body">
            {groups.length === 0 ? (
              <div className="hygiene-group-empty">
                <IconCheck size={14} />
                <span>Clean — zero exact or same-title duplicates detected.</span>
              </div>
            ) : (
              groups.map((grp) => (
                <div key={grp.group_id} className="hygiene-dup-cluster">
                  <div className="hygiene-dup-cluster-head">
                    <span style={{ fontWeight: 600, fontSize: 13 }}>{grp.label}</span>
                    <span className="pill">
                      {grp.duplicate_kind === 'exact_hash'
                        ? 'Exact SHA-256 Match'
                        : 'Same Normalized Title'}
                    </span>
                  </div>
                  <div className="hygiene-dup-cluster-rows">
                    {grp.items.map((item) => renderCandidateRow(item, grp.keep_path))}
                  </div>
                </div>
              ))
            )}
          </div>
        </UiCollapsiblePanel>
      </UiCollapsible>
    );
  };

  return (
    <div className={`page-wrap hygiene-page ${previewReq ? 'has-preview-drawer' : ''}`}>
      <div className="page-header">
        <div>
          <div className="eyebrow">Owner Studio · Soft-Delete Sync Law (ADR-0017)</div>
          <h1 className="page-title">Vault Hygiene &amp; Trash</h1>
          <p className="page-subtitle">
            Detect sync conflicts, empty stubs, duplicates, and stale orphans. Every delete moves
            reversibly into <code className="mono">_system/_trash/</code> for 30 days and never
            auto-checks linked notes.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span className="pill tabular">
            Trash Bin: {trashItems.length} ({formatBytes(trashTotalBytes)})
          </span>
        </div>
      </div>

      <UiTabs
        value={activeTab}
        onValueChange={(v) => {
          if (v === 'scanner' || v === 'trash') setActiveTab(v);
        }}
      >
        <UiTabsList aria-label="Vault Hygiene sections">
          <UiTabsTab value="scanner" data-hygiene-tab="scanner">
            <IconClean size={13} />
            <span>Trash Scanner</span>
            {report && (
              <span className="mono tabular" style={{ fontSize: 11, opacity: 0.75 }}>
                ({report.summary.total_candidates})
              </span>
            )}
          </UiTabsTab>
          <UiTabsTab value="trash" data-hygiene-tab="trash">
            <IconTrash size={13} />
            <span>Trash Bin (30d)</span>
            <span className="mono tabular" style={{ fontSize: 11, opacity: 0.75 }}>
              ({trashItems.length})
            </span>
          </UiTabsTab>
        </UiTabsList>

        <UiTabsPanel value="scanner">
          <div className="panel hygiene-control-bar">
            <div className="hygiene-control-left">
              <UiButton
                variant="primary"
                disabled={scanning}
                onClick={() => void handleRunScan(includeJev)}
                data-action="run-hygiene-scan"
              >
                {scanning ? <IconLoader size={14} /> : <IconClean size={14} />}
                <span>{scanning ? 'Scanning Vault...' : 'Run Trash Scan'}</span>
              </UiButton>

              <div className="hygiene-jev-toggle">
                <UiSwitch
                  id="hygiene-include-jev"
                  checked={includeJev}
                  onCheckedChange={setIncludeJev}
                  disabled={scanning}
                  aria-label="Include Jev AI scoring"
                />
                <label htmlFor="hygiene-include-jev" className="hygiene-jev-label">
                  <IconSpark size={13} />
                  <span>Include Jev AI</span>
                </label>
              </div>
            </div>

            {report && (
              <div className="mono tabular" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                Scanned {report.scanned_files.toLocaleString()} files ·{' '}
                {formatRelativeTime(report.scanned_at)}
                {report.include_jev ? ' · Jev AI enabled' : ' · Deterministic'}
              </div>
            )}
          </div>

          {report && (
            <div className="grid-stats hygiene-stats-strip">
              <div className="stat-card">
                <div className="stat-label">Candidates Found</div>
                <div className="stat-value tabular">{report.summary.total_candidates}</div>
                <div className="stat-hint">Across 4 hygiene categories</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Reclaimable Size</div>
                <div className="stat-value tabular">
                  {formatBytes(report.summary.reclaimable_bytes)}
                </div>
                <div className="stat-hint">Total redundant clutter</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Checked Count</div>
                <div className="stat-value tabular">{checkedPaths.size}</div>
                <div className="stat-hint">{formatBytes(checkedBytes)} selected</div>
              </div>
              <div className="stat-card">
                <div className="stat-label">Files Scanned</div>
                <div className="stat-value tabular">{report.scanned_files.toLocaleString()}</div>
                <div className="stat-hint">Keys/ &amp; Finance/ airgapped</div>
              </div>
            </div>
          )}

          {scanning && <HygieneScanProgress mode="scan" includeJev={includeJev} />}
          {bulkBusy && !scanning && (
            <HygieneScanProgress mode="trash" itemCount={bulkPendingCount} />
          )}

          {scanning && !report ? (
            <StudioListSkeleton rows={5} />
          ) : !report ? (
            <div className="panel empty-state">
              <IconClean size={24} />
              <div style={{ fontWeight: 600, fontSize: 15, marginTop: 10 }}>
                Ready to Scan Your Canonical Vault
              </div>
              <p style={{ maxWidth: '54ch', margin: '6px auto 16px', fontSize: 13.5 }}>
                Click <strong>Run Trash Scan</strong> to inspect Syncthing conflicts, empty/untitled
                stubs, exact &amp; same-title duplicates, and stale orphans. Nothing is deleted
                until you review and confirm.
              </p>
              <UiButton variant="primary" onClick={() => void handleRunScan(includeJev)}>
                <IconClean size={14} />
                <span>Run Trash Scan</span>
              </UiButton>
            </div>
          ) : (
            <div className="hygiene-groups-stack">
              {renderCategoryGroup({
                id: 'sync_conflicts',
                title: 'Syncthing & Sync Conflicts',
                subtitle: 'Leftover *.sync-conflict-*, *.conflict.md, and _conflicts/ artifacts.',
                items: report.sync_conflicts,
              })}

              {renderCategoryGroup({
                id: 'empty_untitled',
                title: 'Empty & Untitled Stubs',
                subtitle: '0-byte files, Untitled*.md/.canvas/.base scratches, and < 15-word unlinked stubs.',
                items: report.empty_untitled,
              })}

              {renderDuplicatesGroup(report.duplicates)}

              {renderCategoryGroup({
                id: 'stale_orphans',
                title: 'Stale Orphans / Jev Low-Value',
                subtitle:
                  'Untouched > 90 days, 0 incoming & 0 outgoing links, < 80 words (never pre-checked when linked).',
                items: report.stale_orphans,
              })}
            </div>
          )}

          {report && report.summary.total_candidates > 0 && (
            <div className="hygiene-sticky-bar" role="region" aria-label="Bulk trash action bar">
              <div className="hygiene-sticky-info">
                <span className="tabular" style={{ fontWeight: 600 }}>
                  {checkedPaths.size} item{checkedPaths.size === 1 ? '' : 's'} selected
                </span>
                <span className="mono tabular" style={{ fontSize: 12, color: 'var(--ink-3)' }}>
                  ({formatBytes(checkedBytes)}) · Soft-delete to 30-day Trash Bin
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {checkedPaths.size > 0 && (
                  <UiButton
                    size="sm"
                    variant="ghost"
                    onClick={() => setCheckedPaths(new Set())}
                    disabled={bulkBusy}
                  >
                    Clear Selection
                  </UiButton>
                )}
                <UiButton
                  variant="danger"
                  disabled={checkedPaths.size === 0 || bulkBusy}
                  onClick={handleBulkTrash}
                  data-action="move-selected-to-trash"
                >
                  {bulkBusy ? <IconLoader size={13} /> : <IconTrash size={13} />}
                  <span>
                    {bulkBusy
                      ? 'Moving to Trash...'
                      : `Move Selected (${checkedPaths.size}) to Trash`}
                  </span>
                </UiButton>
              </div>
            </div>
          )}
        </UiTabsPanel>

        <UiTabsPanel value="trash">
          <div className="panel hygiene-control-bar">
            <div className="hygiene-control-left">
              <div className="mono tabular" style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>
                <strong>{trashItems.length}</strong> trashed file
                {trashItems.length === 1 ? '' : 's'} · {formatBytes(trashTotalBytes)} in{' '}
                <code className="mono">_system/_trash/</code>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <UiButton size="sm" onClick={() => void loadTrash()} disabled={trashLoading}>
                <IconRefresh size={13} />
                <span>Refresh</span>
              </UiButton>
              <UiButton
                size="sm"
                variant="danger"
                disabled={trashItems.length === 0 || emptyBusy}
                onClick={() => setEmptyDialogOpen(true)}
                data-action="empty-trash"
              >
                <IconTrash size={13} />
                <span>Empty Trash</span>
              </UiButton>
            </div>
          </div>

          {trashLoading ? (
            <StudioListSkeleton rows={5} />
          ) : trashItems.length === 0 ? (
            <div className="panel empty-state">
              <IconCheck size={22} />
              <div style={{ fontWeight: 600, fontSize: 15, marginTop: 8 }}>Trash Bin is Empty</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>
                Deleted notes stay recoverable here for 30 days before automatic expiry sweep.
              </div>
            </div>
          ) : (
            <div className="panel trash-list" data-trash-list>
              {trashItems.map((item) => {
                const isBusy = busyTrashId === item.id;
                return (
                  <div key={item.id} className="trash-row">
                    <div className="trash-row-main">
                      <div className="trash-row-top">
                        <span className="trash-row-title">{item.title}</span>
                        <span className="pill">{item.reason}</span>
                        <span
                          className={`pill tabular ${
                            item.days_remaining <= 5 ? 'pill-danger' : 'pill-warn'
                          }`}
                        >
                          {item.days_remaining}d left
                        </span>
                      </div>
                      <div className="hygiene-row-path mono">{item.original_rel_path}</div>
                      <div className="hygiene-row-meta mono tabular">
                        <span>{formatBytes(item.size_bytes)}</span>
                        <span>· {item.word_count}w</span>
                        <span>· Deleted {formatRelativeTime(item.deleted_at)}</span>
                        <span>· Expires {formatShortDate(item.expires_at)}</span>
                      </div>
                    </div>
                    <div className="trash-row-actions">
                      <UiButton
                        size="sm"
                        variant="primary"
                        disabled={isBusy}
                        onClick={() => void handleRestore(item)}
                      >
                        {isBusy ? <IconLoader size={12} /> : <IconUndo size={12} />}
                        <span>Restore</span>
                      </UiButton>
                      <UiButton
                        size="sm"
                        variant="danger"
                        disabled={isBusy}
                        onClick={() => setPurgeTarget(item)}
                      >
                        <IconTrash size={12} />
                        <span>Purge</span>
                      </UiButton>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </UiTabsPanel>
      </UiTabs>

      {/* Live Side-by-Side Preview Drawer */}
      {previewReq && (
        <aside
          className="hygiene-preview-drawer"
          aria-label="Live file preview drawer"
          data-hygiene-preview-drawer
        >
          <div className="hygiene-preview-head">
            <div style={{ minWidth: 0 }}>
              <div className="eyebrow" style={{ marginBottom: 2 }}>
                Live Vault Preview {peerPreviewData ? '· Side-by-Side Comparison' : ''}
              </div>
              <div className="mono" style={{ fontSize: 12, color: 'var(--ink)', wordBreak: 'break-all' }}>
                {previewReq.candidate.path}
              </div>
            </div>
            <UiButton
              size="icon"
              variant="ghost"
              aria-label="Close preview drawer"
              onClick={() => setPreviewReq(null)}
            >
              <IconX size={14} />
            </UiButton>
          </div>

          <div className="hygiene-preview-body">
            {previewLoading ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <ShimmerBlock height={14} width="60%" />
                <ShimmerBlock height={160} width="100%" radius={6} />
              </div>
            ) : previewError ? (
              <div className="lock-inline-notice is-error" role="alert">
                <IconAlert size={14} className="lock-notice-icon" />
                <span>{previewError}</span>
              </div>
            ) : (
              <div className={`hygiene-preview-grid ${peerPreviewData ? 'is-split' : ''}`}>
                {peerPreviewData && (
                  <div className="hygiene-preview-pane">
                    <div className="hygiene-preview-pane-head">
                      <span className="pill pill-public">KEEP · Canonical</span>
                      <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                        {formatBytes(peerPreviewData.size_bytes)} · {peerPreviewData.word_count}w · ↔{' '}
                        {peerPreviewData.backlink_count}
                      </span>
                    </div>
                    <div className="hygiene-preview-pane-path mono">{peerPreviewData.path}</div>
                    <pre className="hygiene-preview-pre">
                      {peerPreviewData.content || '(Empty file)'}
                    </pre>
                  </div>
                )}

                {previewData && (
                  <div className="hygiene-preview-pane">
                    <div className="hygiene-preview-pane-head">
                      <span
                        className={`pill ${
                          previewReq.candidate.recommended_keep ? 'pill-public' : 'pill-warn'
                        }`}
                      >
                        {previewReq.candidate.recommended_keep ? 'KEEP · Canonical' : 'Candidate'}
                      </span>
                      <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                        {formatBytes(previewData.size_bytes)} · {previewData.word_count}w · ↔{' '}
                        {previewData.backlink_count}
                      </span>
                    </div>
                    <div className="hygiene-preview-pane-path mono">{previewData.path}</div>
                    <pre className="hygiene-preview-pre">
                      {previewData.content || '(Empty file)'}
                    </pre>
                    {previewData.truncated && (
                      <div className="mono" style={{ fontSize: 11, color: 'var(--ink-3)', padding: '6px 10px' }}>
                        Preview truncated for performance.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {!previewReq.candidate.recommended_keep && (
            <div className="hygiene-preview-foot">
              <div className="hygiene-preview-check-label">
                <UiCheckbox
                  id="hygiene-preview-include"
                  className="hygiene-checkbox"
                  checked={checkedPaths.has(previewReq.candidate.path)}
                  onCheckedChange={() => toggleCandidate(previewReq.candidate.path)}
                  aria-label="Include in Trash batch"
                />
                <label htmlFor="hygiene-preview-include" style={{ cursor: 'pointer' }}>
                  Include in Trash batch
                </label>
              </div>
              <UiButton size="sm" onClick={() => setPreviewReq(null)}>
                Done
              </UiButton>
            </div>
          )}
        </aside>
      )}

      {/* Confirm Single Permanent Purge */}
      <UiAlertDialog
        open={Boolean(purgeTarget)}
        onOpenChange={(open) => {
          if (!open) setPurgeTarget(null);
        }}
      >
        <UiAlertDialogBackdrop />
        <UiAlertDialogContent className="crud-dialog crud-dialog-compact">
          <div className="panel-head">
            <div>
              <UiAlertDialogTitle className="panel-title crud-dialog-title">
                <IconTrash size={14} />
                <span>Permanently Purge File</span>
              </UiAlertDialogTitle>
              <UiAlertDialogDescription className="crud-dialog-desc">
                Deletes the quarantined file from <code className="mono">_system/_trash/</code>{' '}
                permanently. This cannot be undone from the Trash Bin.
              </UiAlertDialogDescription>
            </div>
            <UiAlertDialogClose className="icon-btn" aria-label="Close purge modal">
              <IconX size={14} />
            </UiAlertDialogClose>
          </div>
          {purgeTarget && (
            <div className="crud-dialog-body">
              <div className="crud-target-card">
                <div style={{ fontWeight: 600 }}>{purgeTarget.title}</div>
                <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>
                  {purgeTarget.original_rel_path} · {formatBytes(purgeTarget.size_bytes)}
                </div>
              </div>
              <div className="crud-dialog-footer">
                <UiAlertDialogClose className="btn">Cancel</UiAlertDialogClose>
                <UiButton
                  variant="danger"
                  disabled={busyTrashId === purgeTarget.id}
                  onClick={() => void handlePurgeSingle()}
                >
                  {busyTrashId === purgeTarget.id ? <IconLoader size={13} /> : <IconTrash size={13} />}
                  <span>Purge Permanently</span>
                </UiButton>
              </div>
            </div>
          )}
        </UiAlertDialogContent>
      </UiAlertDialog>

      {/* Confirm Empty Trash */}
      <UiAlertDialog open={emptyDialogOpen} onOpenChange={setEmptyDialogOpen}>
        <UiAlertDialogBackdrop />
        <UiAlertDialogContent className="crud-dialog crud-dialog-compact">
          <div className="panel-head">
            <div>
              <UiAlertDialogTitle className="panel-title crud-dialog-title">
                <IconAlert size={14} />
                <span>Empty Trash Bin?</span>
              </UiAlertDialogTitle>
              <UiAlertDialogDescription className="crud-dialog-desc">
                Permanently deletes all {trashItems.length} file
                {trashItems.length === 1 ? '' : 's'} ({formatBytes(trashTotalBytes)}) from{' '}
                <code className="mono">_system/_trash/</code>.
              </UiAlertDialogDescription>
            </div>
            <UiAlertDialogClose className="icon-btn" aria-label="Close empty trash confirmation">
              <IconX size={14} />
            </UiAlertDialogClose>
          </div>
          <div className="crud-dialog-body">
            <div className="lock-inline-notice is-error">
              <IconAlert size={14} className="lock-notice-icon" />
              <span>
                Files purged from Trash cannot be restored from the Trash Bin (Git history on the
                VPS still retains prior commits).
              </span>
            </div>
            <div className="crud-dialog-footer">
              <UiAlertDialogClose className="btn">Cancel</UiAlertDialogClose>
              <UiButton
                variant="danger"
                disabled={emptyBusy}
                onClick={() => void handleEmptyTrash()}
              >
                {emptyBusy ? <IconLoader size={13} /> : <IconTrash size={13} />}
                <span>{emptyBusy ? 'Emptying...' : `Empty Trash (${trashItems.length})`}</span>
              </UiButton>
            </div>
          </div>
        </UiAlertDialogContent>
      </UiAlertDialog>
    </div>
  );
}
