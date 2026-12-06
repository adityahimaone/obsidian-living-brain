import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { brainApi } from '@/lib/api';
import type { AuthSession, BrainSseEvent, KnowledgeTreeResponse } from '@/types/brain';

export type ThemeMode = 'light' | 'dark';
export type SseStatus = 'live' | 'connecting' | 'offline';

export interface ToastMessage {
  id: string;
  kind: 'info' | 'success' | 'warn' | 'error';
  title: string;
  detail?: string;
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
  cmdOpen: boolean;
  setCmdOpen: React.Dispatch<React.SetStateAction<boolean>>;
  authModalOpen: boolean;
  setAuthModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sseStatus: SseStatus;
  sseEvents: BrainSseEvent[];
  tree: KnowledgeTreeResponse | null;
  treeLoading: boolean;
  refreshTree: () => Promise<void>;
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
  dataVersion: number;
  bumpDataVersion: () => void;
}

const BrainContext = createContext<BrainContextValue | null>(null);

export function BrainProvider({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useState<AuthSession>({ authenticated: false, is_owner: false });
  const [authLoading, setAuthLoading] = useState(true);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const attr = document.documentElement.getAttribute('data-theme');
    return attr === 'dark' ? 'dark' : 'light';
  });
  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 980);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [sseStatus, setSseStatus] = useState<SseStatus>('connecting');
  const [sseEvents, setSseEvents] = useState<BrainSseEvent[]>([]);
  const [tree, setTree] = useState<KnowledgeTreeResponse | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [dataVersion, setDataVersion] = useState(0);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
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
    setTreeLoading(true);
    try {
      const data = await brainApi.getTree();
      setTree(data);
    } catch {
      // Keep previous tree on transient network failure
    } finally {
      setTreeLoading(false);
    }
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
    void refreshTree();
  }, [refreshTree, auth.is_owner, dataVersion]);

  useEffect(() => {
    const unsub = brainApi.subscribeEvents(
      (ev) => {
        setSseEvents((prev) => [ev, ...prev].slice(0, 60));
        if (
          ev.type === 'KnowledgeTreeMutated' ||
          ev.type === 'VaultDocumentChanged' ||
          ev.type === 'TriageDecisionRecorded' ||
          ev.type === 'AgentProposalApproved'
        ) {
          setDataVersion((v) => v + 1);
        }
        if (ev.type === 'ConflictForkCreated') {
          pushToast({
            kind: 'warn',
            title: 'Conflict fork detected',
            detail: String(ev.payload.fork_path ?? ev.payload.original_path ?? 'Review in Conflicts studio'),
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
  }, [pushToast]);

  // Global Cmd+K / Ctrl+K shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
      cmdOpen,
      setCmdOpen,
      authModalOpen,
      setAuthModalOpen,
      sseStatus,
      sseEvents,
      tree,
      treeLoading,
      refreshTree,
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
      cmdOpen,
      authModalOpen,
      sseStatus,
      sseEvents,
      tree,
      treeLoading,
      refreshTree,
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
