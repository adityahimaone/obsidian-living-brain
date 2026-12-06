import { useEffect, useMemo, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { useRouter } from '@/lib/router';
import { brainApi } from '@/lib/api';
import { colorForDomain } from '@/lib/format';
import type { SearchHit } from '@/types/brain';
import {
  UiDialog,
  UiDialogBackdrop,
  UiDialogContent,
  UiDialogTitle,
  UiTabs,
  UiTabsList,
  UiTabsTab,
} from '@/components/ui';
import {
  IconBot,
  IconCanvas,
  IconClean,
  IconColumns,
  IconFile,
  IconGraph,
  IconHome,
  IconSearch,
  IconSpark,
  IconTree,
} from './Icons';

interface QuickAction {
  id: string;
  label: string;
  subtitle: string;
  to: string;
  ownerOnly?: boolean;
}

const QUICK_ACTIONS: QuickAction[] = [
  { id: 'home', label: 'Home / Dashboard', subtitle: 'Overview, Device Sync & Quick Capture', to: '/' },
  { id: 'browse', label: 'Miller Columns Explorer', subtitle: 'Horizontal multi-column vault browser', to: '/browse' },
  { id: 'tree', label: 'Knowledge Tree Explorer', subtitle: 'Zoomable D3 horizontal & radial tree', to: '/tree' },
  { id: 'graph', label: 'Global Graph View', subtitle: '60 FPS interactive neighborhood graph', to: '/graph' },
  { id: 'canvas', label: 'Knowledge Tree Canvas', subtitle: 'JSON Canvas 1.0 viewer', to: '/canvas/knowledge-tree' },
  { id: 'hygiene', label: 'Vault Hygiene & Trash Scanner', subtitle: 'Scan conflicts, stubs, duplicates, orphans & 30d Trash Bin', to: '/studio/hygiene', ownerOnly: true },
  { id: 'triage', label: 'Jev Triage Console', subtitle: 'Keyboard-driven inbox classification', to: '/studio/triage', ownerOnly: true },
  { id: 'agents', label: 'Agent Memory Inspector', subtitle: 'SSE stream, Staged Proposals, Git revert', to: '/studio/agents', ownerOnly: true },
  { id: 'conflicts', label: 'Conflict Fork Resolver', subtitle: 'Side-by-side merge for _conflicts/', to: '/studio/conflicts', ownerOnly: true },
];

export function CommandPalette() {
  const { cmdOpen, setCmdOpen, auth } = useBrain();
  const { navigate } = useRouter();
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<'hybrid' | 'fts' | 'vector'>('hybrid');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (cmdOpen) {
      setQuery('');
      setHits([]);
      setSelectedIdx(0);
      window.requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [cmdOpen]);

  useEffect(() => {
    if (!cmdOpen) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await brainApi.search(trimmed, { mode, limit: 12 });
        if (!cancelled) {
          setHits(res);
          setSelectedIdx(0);
        }
      } catch {
        if (!cancelled) setHits([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cmdOpen, query, mode]);

  const visibleActions = useMemo(() => {
    const allowed = QUICK_ACTIONS.filter((a) => !a.ownerOnly || auth.is_owner);
    const q = query.trim().toLowerCase();
    if (!q) return allowed;
    return allowed.filter(
      (a) => a.label.toLowerCase().includes(q) || a.subtitle.toLowerCase().includes(q),
    );
  }, [auth.is_owner, query]);

  const totalItems = query.trim() ? hits.length + visibleActions.length : visibleActions.length;

  useEffect(() => {
    if (!cmdOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIdx((i) => (totalItems > 0 ? (i + 1) % totalItems : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIdx((i) => (totalItems > 0 ? (i - 1 + totalItems) % totalItems : 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (query.trim() && selectedIdx < hits.length) {
          const hit = hits[selectedIdx];
          if (hit) {
            setCmdOpen(false);
            navigate(`/n/${encodeURIComponent(hit.slug)}`);
          }
        } else {
          const actIdx = query.trim() ? selectedIdx - hits.length : selectedIdx;
          const act = visibleActions[actIdx];
          if (act) {
            setCmdOpen(false);
            navigate(act.to);
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cmdOpen, hits, visibleActions, selectedIdx, totalItems, query, navigate, setCmdOpen]);

  // ZERO open/close animation on Cmd+K Command Palette (instant prop) — Emil Kowalski / Raycast rule
  return (
    <UiDialog open={cmdOpen} onOpenChange={setCmdOpen}>
      <UiDialogBackdrop instant />
      <UiDialogContent
        instant
        alignTop
        initialFocus="#cmd-palette-input"
        className="cmd-dialog-content"
      >
        <UiDialogTitle className="sr-only">Hybrid search and command palette</UiDialogTitle>

        <div className="cmd-input-row">
          <IconSearch size={16} />
          <input
            id="cmd-palette-input"
            ref={inputRef}
            className="cmd-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notes (FTS5 + vector hybrid) or jump to route..."
            aria-label="Search notes or jump to route"
          />
          <UiTabs
            value={mode}
            onValueChange={(val) => {
              if (val === 'hybrid' || val === 'fts' || val === 'vector') setMode(val);
            }}
          >
            <UiTabsList compact aria-label="Search index mode">
              <UiTabsTab value="hybrid">hybrid</UiTabsTab>
              <UiTabsTab value="fts">fts</UiTabsTab>
              <UiTabsTab value="vector">vector</UiTabsTab>
            </UiTabsList>
          </UiTabs>
          <span className="kbd">ESC</span>
        </div>

        <div className="cmd-results">
          {query.trim() && (
            <>
              <div className="sidebar-section-label" style={{ paddingTop: 4 }}>
                {loading ? 'Searching index...' : `Notes (${hits.length})`}
              </div>
              {!loading && hits.length === 0 && (
                <div style={{ padding: '12px 10px', color: 'var(--ink-3)', fontSize: 13 }}>
                  No indexed notes matched &ldquo;{query}&rdquo;.
                </div>
              )}
              {hits.map((hit, idx) => (
                <button
                  key={`${hit.id}-${hit.slug}`}
                  type="button"
                  className={`cmd-item ${selectedIdx === idx ? 'selected' : ''}`}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => {
                    setCmdOpen(false);
                    navigate(`/n/${encodeURIComponent(hit.slug)}`);
                  }}
                >
                  <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start', minWidth: 0 }}>
                    <span
                      className="domain-dot"
                      style={{ marginTop: 6, background: colorForDomain(hit.tree_path) }}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500, fontSize: 13.5 }}>{hit.title}</div>
                      {hit.snippet && (
                        <div
                          style={{
                            fontSize: 12,
                            color: 'var(--ink-2)',
                            marginTop: 2,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                          }}
                        >
                          {hit.snippet}
                        </div>
                      )}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    {hit.tree_path && <span className="pill">{hit.tree_path}</span>}
                    <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                      {hit.score.toFixed(2)}
                    </span>
                  </div>
                </button>
              ))}
            </>
          )}

          {visibleActions.length > 0 && (
            <>
              <div className="sidebar-section-label" style={{ paddingTop: 6 }}>
                Navigation
              </div>
              {visibleActions.map((act, idx) => {
                const fullIdx = query.trim() ? hits.length + idx : idx;
                return (
                  <button
                    key={act.id}
                    type="button"
                    className={`cmd-item ${selectedIdx === fullIdx ? 'selected' : ''}`}
                    onMouseEnter={() => setSelectedIdx(fullIdx)}
                    onClick={() => {
                      setCmdOpen(false);
                      navigate(act.to);
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      {act.id === 'home' && <IconHome size={14} />}
                      {act.id === 'browse' && <IconColumns size={14} />}
                      {act.id === 'tree' && <IconTree size={14} />}
                      {act.id === 'graph' && <IconGraph size={14} />}
                      {act.id === 'canvas' && <IconCanvas size={14} />}
                      {act.id === 'hygiene' && <IconClean size={14} />}
                      {act.id === 'triage' && <IconSpark size={14} />}
                      {act.id === 'agents' && <IconBot size={14} />}
                      {act.id === 'conflicts' && <IconFile size={14} />}
                      <div>
                        <div style={{ fontWeight: 500, fontSize: 13.5 }}>{act.label}</div>
                        <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>{act.subtitle}</div>
                      </div>
                    </div>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                      {act.to}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </UiDialogContent>
    </UiDialog>
  );
}
