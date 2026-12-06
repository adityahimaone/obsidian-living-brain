import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { brainApi, normalizeDeviceSyncStatus } from '@/lib/api';
import type {
  AuthSession,
  BrainSseEvent,
  DeviceSyncStatus,
  DevicesResponse,
  FoldersResponse,
  KnowledgeTreeResponse,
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
  devices: DevicesResponse | null;
  devicesLoading: boolean;
  refreshDevices: () => Promise<void>;
  trashCount: number;
  refreshTrashCount: () => Promise<void>;
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
  dataVersion: number;
  bumpDataVersion: () => void;
}

const BrainContext = createContext<BrainContextValue | null>(null);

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
  const [devices, setDevices] = useState<DevicesResponse | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [trashCount, setTrashCount] = useState(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [dataVersion, setDataVersion] = useState(0);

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
    }, toast.action ? 7600 : 5200);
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
      setDevices(null);
      setTrashCount(0);
      setChildPaneOpen(false);
      setCmdOpen(false);
      setSecurityModalOpen(false);
      return;
    }
    void refreshTree();
    void refreshFolders();
    void refreshDevices();
    void refreshTrashCount();
  }, [auth.authenticated, refreshTree, refreshFolders, refreshDevices, refreshTrashCount, dataVersion]);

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
        }
        if (
          ev.type === 'KnowledgeTreeMutated' ||
          ev.type === 'VaultDocumentChanged' ||
          ev.type === 'TriageDecisionRecorded' ||
          ev.type === 'AgentProposalApproved' ||
          ev.type === 'note_changed' ||
          ev.type === 'note_deleted'
        ) {
          setDataVersion((v) => v + 1);
        }
        if (ev.type === 'ConflictForkCreated') {
          pushToast({
            kind: 'warn',
            title: 'Conflict fork detected',
            detail: String(
              ev.payload.fork_path ?? ev.payload.original_path ?? 'Review in Conflicts studio',
            ),
          });
        }
        if (ev.type === 'AgentProposalSubmitted') {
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
      devices,
      devicesLoading,
      refreshDevices,
      trashCount,
      refreshTrashCount,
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
      devices,
      devicesLoading,
      refreshDevices,
      trashCount,
      refreshTrashCount,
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
