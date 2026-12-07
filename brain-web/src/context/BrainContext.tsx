import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { brainApi, normalizeDeviceSyncStatus } from '@/lib/api';
import type {
  AuthSession,
  BrainSseEvent,
  DeviceSyncStatus,
  DevicesResponse,
  FolderNode,
  FoldersResponse,
  KnowledgeTreeNode,
  KnowledgeTreeResponse,
  NoteSummary,
} from '@/types/brain';

export type ThemeMode = 'light' | 'dark';
export type SseStatus = 'live' | 'connecting' | 'offline';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastMessage {
  id: string;
  kind: 'info' | 'success' | 'warn' | 'error';
  title: string;
  detail?: string;
  action?: ToastAction;
}

export interface StudioBadgeCounts {
  inbox: number;
  triage_pending: number;
  proposals_open: number;
  conflicts_open: number;
}

export interface OptimisticRemoveInput {
  paths?: string[];
  folderPath?: string;
}

interface OptimisticSettleGuard {
  expiresAt: number;
  paths: Set<string>;
  folderPath: string | null;
}

interface BrainContextValue {
  auth: AuthSession;
  authLoading: boolean;
  refreshAuth: () => Promise<void>;
  setAuth: React.Dispatch<React.SetStateAction<AuthSession>>;
  theme: ThemeMode;
  toggleTheme: () => void;
  sidebarOpen: boolean;
  setSidebarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  childPaneOpen: boolean;
  setChildPaneOpen: React.Dispatch<React.SetStateAction<boolean>>;
  cmdOpen: boolean;
  setCmdOpen: React.Dispatch<React.SetStateAction<boolean>>;
  securityModalOpen: boolean;
  setSecurityModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  passkeyBannerDismissed: boolean;
  dismissPasskeyBanner: () => void;
  sseStatus: SseStatus;
  sseEvents: BrainSseEvent[];
  tree: KnowledgeTreeResponse | null;
  treeLoading: boolean;
  refreshTree: () => Promise<void>;
  folders: FoldersResponse | null;
  foldersLoading: boolean;
  refreshFolders: () => Promise<void>;
  recentNotes: NoteSummary[];
  recentNotesLoading: boolean;
  refreshRecentNotes: () => Promise<void>;
  devices: DevicesResponse | null;
  devicesLoading: boolean;
  refreshDevices: () => Promise<void>;
  trashCount: number;
  setTrashCount: React.Dispatch<React.SetStateAction<number>>;
  refreshTrashCount: () => Promise<void>;
  studioCounts: StudioBadgeCounts;
  refreshStudioCounts: () => Promise<void>;
  optimisticRemove: (input: OptimisticRemoveInput) => () => void;
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => string;
  dismissToast: (id: string) => void;
  dataVersion: number;
  bumpDataVersion: () => void;
}

const BrainContext = createContext<BrainContextValue | null>(null);

const OPTIMISTIC_SETTLE_MS = 1600;

function normalizeRelPath(p: string): string {
  return p.trim().replace(/^\/+|\/+$/g, '');
}

function matchesTargetPath(
  candidatePath: string | undefined | null,
  pathSet: Set<string>,
  folderPrefix: string | null,
): boolean {
  if (!candidatePath) return false;
  const clean = normalizeRelPath(candidatePath);
  if (pathSet.has(clean)) return true;
  if (folderPrefix && (clean === folderPrefix || clean.startsWith(`${folderPrefix}/`))) {
    return true;
  }
  return false;
}

function pruneFolderTree(
  prev: FoldersResponse | null,
  pathSet: Set<string>,
  folderPrefix: string | null,
): { next: FoldersResponse | null; removedFiles: number } {
  if (!prev) return { next: null, removedFiles: 0 };

  let removedFiles = 0;

  const walkFolders = (nodes: FolderNode[]): FolderNode[] => {
    const out: FolderNode[] = [];
    for (const node of nodes) {
      const cleanNodePath = normalizeRelPath(node.path);
      if (
        folderPrefix &&
        (cleanNodePath === folderPrefix || cleanNodePath.startsWith(`${folderPrefix}/`))
      ) {
        removedFiles += node.file_count;
        continue;
      }
      const nextSubfolders = walkFolders(node.folders);
      const nextFiles = node.files.filter((f) => {
        const hit = matchesTargetPath(f.rel_path, pathSet, folderPrefix);
        if (hit) removedFiles += 1;
        return !hit;
      });
      const note_count =
        nextFiles.filter((f) => f.kind === 'note').length +
        nextSubfolders.reduce((s, c) => s + c.note_count, 0);
      const file_count =
        nextFiles.length + nextSubfolders.reduce((s, c) => s + c.file_count, 0);
      out.push({
        ...node,
        folders: nextSubfolders,
        files: nextFiles,
        note_count,
        file_count,
      });
    }
    return out;
  };

  const nextFolders = walkFolders(prev.folders);
  const nextRootFiles = prev.root_files.filter((f) => {
    const hit = matchesTargetPath(f.rel_path, pathSet, folderPrefix);
    if (hit) removedFiles += 1;
    return !hit;
  });

  const totalNotes =
    nextRootFiles.filter((f) => f.kind === 'note').length +
    nextFolders.reduce((s, f) => s + f.note_count, 0);
  const totalFiles =
    nextRootFiles.length + nextFolders.reduce((s, f) => s + f.file_count, 0);
  const totalCanvases = Math.max(0, totalFiles - totalNotes);

  return {
    next: {
      total_notes: totalNotes,
      total_canvases: totalCanvases,
      total_files: totalFiles,
      folders: nextFolders,
      root_files: nextRootFiles,
    },
    removedFiles,
  };
}

function pruneKnowledgeTree(
  prev: KnowledgeTreeResponse | null,
  pathSet: Set<string>,
  folderPrefix: string | null,
): { next: KnowledgeTreeResponse | null; removedNotes: number } {
  if (!prev) return { next: null, removedNotes: 0 };

  const removedIds = new Set<string>();

  const walkNode = (node: KnowledgeTreeNode): KnowledgeTreeNode => {
    const nextNotes = node.notes.filter((n) => {
      const hit = matchesTargetPath(n.rel_path, pathSet, folderPrefix);
      if (hit) removedIds.add(n.id || n.slug || n.rel_path || '');
      return !hit;
    });
    const nextChildren = node.children.map(walkNode);
    const removedHere = node.notes.length - nextNotes.length;
    const childTotal = nextChildren.reduce((s, c) => s + c.note_count, 0);
    const nextCount =
      node.notes.length > 0 || nextChildren.length > 0
        ? Math.max(nextNotes.length + childTotal, Math.max(0, node.note_count - removedHere))
        : Math.max(0, node.note_count - removedHere);
    // Keep note_count exact when all direct notes are present in tree payload
    const exactCount = nextNotes.length + childTotal;
    return {
      ...node,
      notes: nextNotes,
      children: nextChildren,
      note_count: node.note_count === node.notes.length + node.children.reduce((s, c) => s + c.note_count, 0)
        ? exactCount
        : nextCount,
    };
  };

  const nextRoots = prev.roots.map(walkNode);
  const nextUnclassified = (prev.unclassified_notes ?? []).filter((n) => {
    const hit = matchesTargetPath(n.rel_path, pathSet, folderPrefix);
    if (hit) removedIds.add(n.id || n.slug || n.rel_path || '');
    return !hit;
  });

  const removedNotes = removedIds.size;
  return {
    next: {
      ...prev,
      roots: nextRoots,
      unclassified_notes: nextUnclassified,
      unclassified_count: nextUnclassified.length,
      total_notes: Math.max(0, prev.total_notes - removedNotes),
    },
    removedNotes,
  };
}

function sortDevices(list: DeviceSyncStatus[]): DeviceSyncStatus[] {
  return [...list].sort((a, b) => {
    if (a.role === 'hub' && b.role !== 'hub') return -1;
    if (b.role === 'hub' && a.role !== 'hub') return 1;
    if (a.is_ws_connected !== b.is_ws_connected) return a.is_ws_connected ? -1 : 1;
    if (a.is_tailscale_online !== b.is_tailscale_online) return a.is_tailscale_online ? -1 : 1;
    return a.device_name.localeCompare(b.device_name);
  });
}

export function BrainProvider({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useState<AuthSession>({
    authenticated: false,
    is_owner: false,
    has_passkeys: false,
    passkey_count: 0,
    password_enabled: true,
  });
  const [authLoading, setAuthLoading] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const attr = document.documentElement.getAttribute('data-theme');
    return attr === 'dark' ? 'dark' : 'light';
  });
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 980);
  const [childPaneOpen, setChildPaneOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [passkeyBannerDismissed, setPasskeyBannerDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('brain-passkey-banner-dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [sseStatus, setSseStatus] = useState<SseStatus>('offline');
  const [sseEvents, setSseEvents] = useState<BrainSseEvent[]>([]);
  const [tree, setTree] = useState<KnowledgeTreeResponse | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [folders, setFolders] = useState<FoldersResponse | null>(null);
  const [foldersLoading, setFoldersLoading] = useState(false);
  const [recentNotes, setRecentNotes] = useState<NoteSummary[]>([]);
  const [recentNotesLoading, setRecentNotesLoading] = useState(false);
  const [devices, setDevices] = useState<DevicesResponse | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [trashCount, setTrashCount] = useState(0);
  const [studioCounts, setStudioCounts] = useState<StudioBadgeCounts>({
    inbox: 0,
    triage_pending: 0,
    proposals_open: 0,
    conflicts_open: 0,
  });
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [dataVersion, setDataVersion] = useState(0);

  // Live refs for zero-stale-closure snapshots inside optimisticRemove & SSE handlers
  const treeRef = useRef<KnowledgeTreeResponse | null>(tree);
  const foldersRef = useRef<FoldersResponse | null>(folders);
  const recentNotesRef = useRef<NoteSummary[]>(recentNotes);
  const trashCountRef = useRef<number>(trashCount);
  const settleGuardsRef = useRef<OptimisticSettleGuard[]>([]);

  treeRef.current = tree;
  foldersRef.current = folders;
  recentNotesRef.current = recentNotes;
  trashCountRef.current = trashCount;

  const dismissPasskeyBanner = useCallback(() => {
    setPasskeyBannerDismissed(true);
    try {
      sessionStorage.setItem('brain-passkey-banner-dismissed', '1');
    } catch {
      // ignore
    }
  }, []);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, toast.action ? 8000 : 5200);
    return id;
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const bumpDataVersion = useCallback(() => {
    setDataVersion((v) => v + 1);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try {
        localStorage.setItem('brain-theme', next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const refreshTree = useCallback(async () => {
    if (!auth.authenticated) {
      setTree(null);
      setTreeLoading(false);
      return;
    }
    setTreeLoading(true);
    try {
      const data = await brainApi.getTree();
      setTree(data);
    } catch {
      // Keep previous tree on transient network failure
    } finally {
      setTreeLoading(false);
    }
  }, [auth.authenticated]);

  const refreshFolders = useCallback(async () => {
    if (!auth.authenticated) {
      setFolders(null);
      setFoldersLoading(false);
      return;
    }
    setFoldersLoading(true);
    try {
      const data = await brainApi.getFolders();
      setFolders(data);
    } catch {
      // Keep previous folders on transient network failure
    } finally {
      setFoldersLoading(false);
    }
  }, [auth.authenticated]);

  const refreshRecentNotes = useCallback(async () => {
    if (!auth.authenticated) {
      setRecentNotes([]);
      setRecentNotesLoading(false);
      return;
    }
    setRecentNotesLoading(true);
    try {
      const list = await brainApi.listRecentNotes(40);
      setRecentNotes(list);
    } catch {
      // Keep previous recentNotes on transient failure
    } finally {
      setRecentNotesLoading(false);
    }
  }, [auth.authenticated]);

  const refreshDevices = useCallback(async () => {
    if (!auth.authenticated) {
      setDevices(null);
      setDevicesLoading(false);
      return;
    }
    setDevicesLoading(true);
    try {
      const data = await brainApi.listDevices();
      setDevices({
        head_seq: data.head_seq,
        total_files: data.total_files,
        devices: sortDevices(data.devices),
      });
    } catch {
      // Keep previous devices on transient failure
    } finally {
      setDevicesLoading(false);
    }
  }, [auth.authenticated]);

  const refreshTrashCount = useCallback(async () => {
    if (!auth.authenticated || !auth.is_owner) {
      setTrashCount(0);
      return;
    }
    try {
      const res = await brainApi.listTrash();
      setTrashCount(res.total_count);
    } catch {
      // Keep previous trashCount on transient error
    }
  }, [auth.authenticated, auth.is_owner]);

  const refreshStudioCounts = useCallback(async () => {
    if (!auth.authenticated || !auth.is_owner) {
      setStudioCounts({ inbox: 0, triage_pending: 0, proposals_open: 0, conflicts_open: 0 });
      return;
    }
    try {
      const act = await brainApi.getStudioActivity();
      if (act.counts) {
        setStudioCounts({
          inbox: act.counts.inbox,
          triage_pending: act.counts.triage_pending,
          proposals_open: act.counts.proposals_open,
          conflicts_open: act.counts.conflicts_open,
        });
      }
    } catch {
      // Keep previous studioCounts on transient error
    }
  }, [auth.authenticated, auth.is_owner]);

  const optimisticRemove = useCallback((input: OptimisticRemoveInput): (() => void) => {
    const pathSet = new Set((input.paths ?? []).map(normalizeRelPath).filter(Boolean));
    const folderPrefix = input.folderPath ? normalizeRelPath(input.folderPath) : null;
    if (pathSet.size === 0 && !folderPrefix) {
      return () => {};
    }

    const snapTree = treeRef.current;
    const snapFolders = foldersRef.current;
    const snapRecents = recentNotesRef.current;
    const snapTrashCount = trashCountRef.current;

    const { next: nextFolders, removedFiles } = pruneFolderTree(snapFolders, pathSet, folderPrefix);
    const { next: nextTree, removedNotes } = pruneKnowledgeTree(snapTree, pathSet, folderPrefix);
    const nextRecents = snapRecents.filter(
      (n) => !matchesTargetPath(n.rel_path, pathSet, folderPrefix),
    );
    const delta = Math.max(pathSet.size, removedFiles, removedNotes);
    const nextTrashCount = snapTrashCount + delta;

    // Register settle guard so local SSE echo does not trigger redundant refetch storm
    const guard: OptimisticSettleGuard = {
      expiresAt: Date.now() + OPTIMISTIC_SETTLE_MS,
      paths: pathSet,
      folderPath: folderPrefix,
    };
    const now = Date.now();
    settleGuardsRef.current = [
      ...settleGuardsRef.current.filter((g) => g.expiresAt > now),
      guard,
    ];

    setFolders(nextFolders);
    setTree(nextTree);
    setRecentNotes(nextRecents);
    setTrashCount(nextTrashCount);

    let rolledBack = false;
    return () => {
      if (rolledBack) return;
      rolledBack = true;
      settleGuardsRef.current = settleGuardsRef.current.filter((g) => g !== guard);
      setFolders(snapFolders);
      setTree(snapTree);
      setRecentNotes(snapRecents);
      setTrashCount(snapTrashCount);
    };
  }, []);

  const refreshAuth = useCallback(async () => {
    setAuthLoading(true);
    try {
      const me = await brainApi.getAuthMe();
      setAuth(me);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (!auth.authenticated) {
      setTree(null);
      setFolders(null);
      setRecentNotes([]);
      setDevices(null);
      setTrashCount(0);
      setStudioCounts({ inbox: 0, triage_pending: 0, proposals_open: 0, conflicts_open: 0 });
      setChildPaneOpen(false);
      setCmdOpen(false);
      setSecurityModalOpen(false);
      return;
    }
    void refreshTree();
    void refreshFolders();
    void refreshRecentNotes();
    void refreshDevices();
    void refreshTrashCount();
    void refreshStudioCounts();
  }, [
    auth.authenticated,
    refreshTree,
    refreshFolders,
    refreshRecentNotes,
    refreshDevices,
    refreshTrashCount,
    refreshStudioCounts,
    dataVersion,
  ]);

  // Periodic light refresh of devices while authenticated (30s fallback alongside live SSE)
  useEffect(() => {
    if (!auth.authenticated) return;
    const timer = window.setInterval(() => {
      void refreshDevices();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [auth.authenticated, refreshDevices]);

  // Connect SSE ONLY when authenticated — zero 401 console errors on Lock Screen
  useEffect(() => {
    if (!auth.authenticated) {
      setSseStatus('offline');
      return;
    }
    const isGuardedByLocalOptimistic = (paths: string[], folderPath: string | null): boolean => {
      const now = Date.now();
      settleGuardsRef.current = settleGuardsRef.current.filter((g) => g.expiresAt > now);
      if (settleGuardsRef.current.length === 0) return false;
      const cleanFolder = folderPath ? normalizeRelPath(folderPath) : null;
      return settleGuardsRef.current.some((g) => {
        if (cleanFolder && g.folderPath && cleanFolder === g.folderPath) return true;
        if (paths.length > 0) {
          return paths.every((p) => matchesTargetPath(p, g.paths, g.folderPath));
        }
        return false;
      });
    };

    const unsub = brainApi.subscribeEvents(
      (ev) => {
        setSseEvents((prev) => [ev, ...prev].slice(0, 60));

        if (ev.type === 'device_sync_updated') {
          const payloadObj = ev.payload;
          const nestedPayload =
            payloadObj.payload && typeof payloadObj.payload === 'object'
              ? (payloadObj.payload as Record<string, unknown>)
              : null;
          const rawDevice =
            (payloadObj.device && typeof payloadObj.device === 'object'
              ? (payloadObj.device as Record<string, unknown>)
              : null) ||
            (nestedPayload?.device && typeof nestedPayload.device === 'object'
              ? (nestedPayload.device as Record<string, unknown>)
              : null);
          if (rawDevice) {
            const updated = normalizeDeviceSyncStatus(rawDevice);
            setDevices((prev) => {
              const existing = prev?.devices ?? [];
              const nextList = existing.some((d) => d.device_id === updated.device_id)
                ? existing.map((d) => (d.device_id === updated.device_id ? updated : d))
                : [...existing, updated];
              return {
                head_seq: Math.max(prev?.head_seq ?? 0, updated.head_seq),
                total_files: Math.max(prev?.total_files ?? 0, updated.total_files),
                devices: sortDevices(nextList),
              };
            });
          }
          return;
        }

        if (ev.type === 'vault_batch_deleted') {
          const raw = ev.payload;
          const nested =
            raw.payload && typeof raw.payload === 'object'
              ? (raw.payload as Record<string, unknown>)
              : raw;
          const deletedPaths = Array.isArray(nested.paths)
            ? nested.paths.map((p) => normalizeRelPath(String(p))).filter(Boolean)
            : Array.isArray(raw.paths)
              ? raw.paths.map((p) => normalizeRelPath(String(p))).filter(Boolean)
              : [];
          const folderPath =
            typeof nested.folder_path === 'string' && nested.folder_path.trim()
              ? normalizeRelPath(nested.folder_path)
              : typeof raw.folder_path === 'string' && raw.folder_path.trim()
                ? normalizeRelPath(raw.folder_path)
                : null;
          const nextServerTrashCount =
            typeof nested.trash_count === 'number'
              ? nested.trash_count
              : typeof raw.trash_count === 'number'
                ? raw.trash_count
                : null;

          if (nextServerTrashCount !== null) {
            setTrashCount(nextServerTrashCount);
          }

          // Suppress redundant full-vault refetch if this tab just optimistically applied this delete
          if (isGuardedByLocalOptimistic(deletedPaths, folderPath)) {
            return;
          }

          // Multi-tab / external device batch delete: prune immediately without storming full APIs
          const pathSet = new Set(deletedPaths);
          if (pathSet.size > 0 || folderPath) {
            setFolders((prev) => pruneFolderTree(prev, pathSet, folderPath).next);
            setTree((prev) => pruneKnowledgeTree(prev, pathSet, folderPath).next);
            setRecentNotes((prev) =>
              prev.filter((n) => !matchesTargetPath(n.rel_path, pathSet, folderPath)),
            );
          } else {
            setDataVersion((v) => v + 1);
          }
          return;
        }

        if (ev.type === 'note_deleted') {
          const relPath =
            typeof ev.payload.rel_path === 'string'
              ? ev.payload.rel_path
              : typeof ev.payload.path === 'string'
                ? ev.payload.path
                : '';
          if (relPath && isGuardedByLocalOptimistic([relPath], null)) {
            if (typeof ev.payload.trash_count === 'number') {
              setTrashCount(ev.payload.trash_count);
            }
            return;
          }
          setDataVersion((v) => v + 1);
          return;
        }

        if (
          ev.type === 'KnowledgeTreeMutated' ||
          ev.type === 'VaultDocumentChanged' ||
          ev.type === 'TriageDecisionRecorded' ||
          ev.type === 'AgentProposalApproved' ||
          ev.type === 'note_changed'
        ) {
          // If a local optimistic delete is settling, avoid immediate refetch storms from echo events
          const now = Date.now();
          settleGuardsRef.current = settleGuardsRef.current.filter((g) => g.expiresAt > now);
          if (
            (ev.type === 'VaultDocumentChanged' || ev.type === 'KnowledgeTreeMutated') &&
            settleGuardsRef.current.length > 0
          ) {
            return;
          }
          setDataVersion((v) => v + 1);
        }

        if (ev.type === 'ConflictForkCreated') {
          setStudioCounts((prev) => ({ ...prev, conflicts_open: prev.conflicts_open + 1 }));
          pushToast({
            kind: 'warn',
            title: 'Conflict fork detected',
            detail: String(
              ev.payload.fork_path ?? ev.payload.original_path ?? 'Review in Conflicts studio',
            ),
          });
        }
        if (ev.type === 'AgentProposalSubmitted') {
          setStudioCounts((prev) => ({ ...prev, proposals_open: prev.proposals_open + 1 }));
          pushToast({
            kind: 'info',
            title: 'New staged agent proposal',
            detail: String(ev.payload.agent_id ?? 'Agent submitted a diff for review'),
          });
        }
      },
      setSseStatus,
    );
    return unsub;
  }, [auth.authenticated, pushToast]);

  // Global Cmd+K / Ctrl+K shortcut (only active when vault is unlocked)
  useEffect(() => {
    if (!auth.authenticated) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [auth.authenticated]);

  const value = useMemo<BrainContextValue>(
    () => ({
      auth,
      authLoading,
      refreshAuth,
      setAuth,
      theme,
      toggleTheme,
      sidebarOpen,
      setSidebarOpen,
      childPaneOpen,
      setChildPaneOpen,
      cmdOpen,
      setCmdOpen,
      securityModalOpen,
      setSecurityModalOpen,
      passkeyBannerDismissed,
      dismissPasskeyBanner,
      sseStatus,
      sseEvents,
      tree,
      treeLoading,
      refreshTree,
      folders,
      foldersLoading,
      refreshFolders,
      recentNotes,
      recentNotesLoading,
      refreshRecentNotes,
      devices,
      devicesLoading,
      refreshDevices,
      trashCount,
      setTrashCount,
      refreshTrashCount,
      studioCounts,
      refreshStudioCounts,
      optimisticRemove,
      toasts,
      pushToast,
      dismissToast,
      dataVersion,
      bumpDataVersion,
    }),
    [
      auth,
      authLoading,
      refreshAuth,
      theme,
      toggleTheme,
      sidebarOpen,
      childPaneOpen,
      cmdOpen,
      securityModalOpen,
      passkeyBannerDismissed,
      dismissPasskeyBanner,
      sseStatus,
      sseEvents,
      tree,
      treeLoading,
      refreshTree,
      folders,
      foldersLoading,
      refreshFolders,
      recentNotes,
      recentNotesLoading,
      refreshRecentNotes,
      devices,
      devicesLoading,
      refreshDevices,
      trashCount,
      refreshTrashCount,
      studioCounts,
      refreshStudioCounts,
      optimisticRemove,
      toasts,
      pushToast,
      dismissToast,
      dataVersion,
      bumpDataVersion,
    ],
  );

  return <BrainContext.Provider value={value}>{children}</BrainContext.Provider>;
}

export function useBrain(): BrainContextValue {
  const ctx = useContext(BrainContext);
  if (!ctx) throw new Error('useBrain must be used inside BrainProvider');
  return ctx;
}
