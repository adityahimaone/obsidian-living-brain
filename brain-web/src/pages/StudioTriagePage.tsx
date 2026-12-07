import { useCallback, useEffect, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { colorForDomain, formatRelativeTime, maturityLabel } from '@/lib/format';
import { Link } from '@/lib/router';
import type { TriageItem } from '@/types/brain';
import { StudioListSkeleton } from '@/components/Skeletons';
import { IconAlert, IconCheck, IconGlobe, IconLock, IconSpark, IconX } from '@/components/Icons';

export default function StudioTriagePage() {
  const { auth, dataVersion, pushToast, bumpDataVersion } = useBrain();
  const [items, setItems] = useState<TriageItem[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    if (!auth.is_owner) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await brainApi.listTriage();
      setItems(list.filter((i) => i.status === 'PENDING'));
      setSelectedIdx(0);
    } finally {
      setLoading(false);
    }
  }, [auth.is_owner]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const active = items[selectedIdx] ?? null;

  const act = useCallback(
    async (
      item: TriageItem,
      action: 'approve' | 'override' | 'lock' | 'dismiss',
      treePath?: string,
    ) => {
      if (busyId != null) return;
      setBusyId(item.id);
      try {
        await brainApi.decideTriage({
          id: item.id,
          note_id: item.note_id,
          action,
          tree_path: treePath ?? item.suggested_path,
          lock: action === 'lock' || action === 'override',
        });
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        setSelectedIdx((idx) => Math.max(0, Math.min(idx, items.length - 2)));
        bumpDataVersion();
        pushToast({
          kind: 'success',
          title: `Triage ${action} recorded`,
          detail: `${item.title} → ${treePath ?? item.suggested_path}`,
        });
      } catch (err) {
        pushToast({
          kind: 'error',
          title: 'Triage action failed',
          detail: err instanceof Error ? err.message : 'Server error',
        });
      } finally {
        setBusyId(null);
      }
    },
    [busyId, items.length, bumpDataVersion, pushToast],
  );

  // Keyboard shortcuts: a approve, 1-3 pick candidate, l lock, d dismiss, j/k navigate
  useEffect(() => {
    if (!auth.is_owner || !active) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey) return;
      const key = e.key.toLowerCase();
      if (key === 'a') {
        e.preventDefault();
        void act(active, 'approve', active.suggested_path);
      } else if (key === 'l') {
        e.preventDefault();
        void act(active, 'lock', active.suggested_path);
      } else if (key === 'd') {
        e.preventDefault();
        void act(active, 'dismiss');
      } else if (key === '1' || key === '2' || key === '3') {
        const cand = active.top_candidates[Number(key) - 1];
        if (cand) {
          e.preventDefault();
          void act(active, 'override', cand.tree_path);
        }
      } else if (key === 'j' || key === 'arrowdown') {
        e.preventDefault();
        setSelectedIdx((i) => (items.length ? (i + 1) % items.length : 0));
      } else if (key === 'k' || key === 'arrowup') {
        e.preventDefault();
        setSelectedIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [auth.is_owner, active, act, items.length]);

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

  return (
    <div className="page-wrap">
      <div className="page-header">
        <div>
          <div className="eyebrow">Owner Studio · TypeSafe AI Jev System-1</div>
          <h1 className="page-title">Jev Triage Console</h1>
          <p className="page-subtitle">
            Review notes held in <code className="mono">00-Inbox/</code> below auto-file confidence
            (0.85) or flagged by the sensitivity circuit breaker. Every override logs to{' '}
            <code className="mono">_system/jev-feedback.jsonl</code>.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span className="pill"><span className="kbd">a</span> Approve</span>
          <span className="pill"><span className="kbd">1-3</span> Pick Candidate</span>
          <span className="pill"><span className="kbd">l</span> Lock</span>
          <span className="pill"><span className="kbd">d</span> Dismiss</span>
        </div>
      </div>

      {loading ? (
        <StudioListSkeleton rows={5} />
      ) : items.length === 0 ? (
        <div className="panel empty-state">
          <IconSpark size={20} />
          <div style={{ fontWeight: 600, marginTop: 8 }}>Inbox Triage Clear</div>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            All high-confidence notes were auto-filed cleanly.
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: '300px minmax(0, 1fr)', gap: 18 }}>
          <div className="panel" style={{ alignSelf: 'start' }}>
            <div className="panel-head">
              <h2 className="panel-title">Queue ({items.length})</h2>
              <span className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                j / k
              </span>
            </div>
            <div className="note-list">
              {items.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className="note-list-row"
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    border: 'none',
                    borderBottom: '1px solid var(--border)',
                    cursor: 'pointer',
                    background: idx === selectedIdx ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13.5 }}>{item.title}</div>
                    <div className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 3 }}>
                      {item.suggested_path} · {Math.round(item.confidence * 100)}%
                    </div>
                  </div>
                  {item.sensitive_prob >= 0.2 && (
                    <span className="pill pill-danger" title="Sensitive candidate">
                      <IconAlert size={11} />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          {active && (
            <div className="panel" style={{ padding: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                    {active.rel_path} · queued {formatRelativeTime(active.created_at)}
                  </div>
                  <h2 className="serif" style={{ margin: '4px 0 0', fontSize: 24, fontWeight: 500 }}>
                    <Link to={`/n/${encodeURIComponent(active.slug)}`}>{active.title}</Link>
                  </h2>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {active.sensitive_prob >= 0.2 && (
                    <span className="pill pill-danger tabular">
                      <IconAlert size={11} />
                      is_sensitive_candidate {(active.sensitive_prob * 100).toFixed(0)}%
                    </span>
                  )}
                  {active.public_prob >= 0.65 && (
                    <span className="pill pill-public tabular">
                      <IconGlobe size={11} />
                      suggest_public {(active.public_prob * 100).toFixed(0)}%
                    </span>
                  )}
                </div>
              </div>

              {active.excerpt && (
                <p
                  style={{
                    margin: '14px 0 18px',
                    padding: 12,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-sm)',
                    fontSize: 13.5,
                    color: 'var(--ink-2)',
                  }}
                >
                  {active.excerpt}
                </p>
              )}

              {/* Top-3 Jev Choice Probability Bars */}
              <div style={{ marginBottom: 20 }}>
                <div className="eyebrow">Top-3 Jev Choice Candidates (Press 1–3 to Override &amp; Lock)</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {active.top_candidates.slice(0, 3).map((cand, i) => {
                    const pct = Math.round(cand.probability * 100);
                    return (
                      <div
                        key={cand.tree_path}
                        style={{
                          padding: 10,
                          border: '1px solid var(--border)',
                          borderRadius: 'var(--radius-sm)',
                          background: i === 0 ? 'var(--bg)' : 'var(--surface)',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                            marginBottom: 6,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="kbd">{i + 1}</span>
                            <span
                              className="domain-dot"
                              style={{ background: colorForDomain(cand.tree_path) }}
                            />
                            <span style={{ fontWeight: 600 }}>{cand.label || cand.tree_path}</span>
                            <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                              {cand.tree_path}
                            </span>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span className="mono tabular" style={{ fontWeight: 600 }}>
                              {pct}%
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={busyId === active.id}
                              onClick={() => void act(active, i === 0 ? 'approve' : 'override', cand.tree_path)}
                            >
                              Pick
                            </button>
                          </div>
                        </div>
                        <div className="prob-bar-track">
                          <div
                            className="prob-bar-fill"
                            style={{
                              width: `${Math.max(2, Math.min(100, pct))}%`,
                              background: colorForDomain(cand.tree_path),
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Score Maturity Meter */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: 12,
                  marginBottom: 20,
                  padding: 12,
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--bg-subtle)',
                }}
              >
                <div>
                  <div className="eyebrow" style={{ marginBottom: 4 }}>
                    Jev Score — Maturity Meter
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                    <strong className="tabular" style={{ fontSize: 20 }}>
                      {active.maturity_score != null ? active.maturity_score.toFixed(1) : '—'}
                    </strong>
                    <span style={{ fontSize: 12.5, color: 'var(--ink-2)' }}>
                      / 5.0 ({maturityLabel(active.maturity_score)})
                    </span>
                  </div>
                  <div className="prob-bar-track" style={{ marginTop: 6 }}>
                    <div
                      className="prob-bar-fill"
                      style={{
                        width: `${Math.min(100, ((active.maturity_score ?? 0) / 5) * 100)}%`,
                        background: 'var(--ok)',
                      }}
                    />
                  </div>
                </div>

                <div>
                  <div className="eyebrow" style={{ marginBottom: 4 }}>
                    Noul Safety Signals
                  </div>
                  <div className="mono tabular" style={{ fontSize: 12.5 }}>
                    Sensitive: {(active.sensitive_prob * 100).toFixed(0)}% (gate &lt; 20%)
                  </div>
                  <div className="mono tabular" style={{ fontSize: 12.5, marginTop: 3 }}>
                    Public fit: {(active.public_prob * 100).toFixed(0)}% (manual opt-in only)
                  </div>
                </div>
              </div>

              {/* Action Row */}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busyId === active.id}
                  onClick={() => void act(active, 'approve', active.suggested_path)}
                >
                  <IconCheck size={14} />
                  <span>Approve Top Choice (a)</span>
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busyId === active.id}
                  onClick={() => void act(active, 'lock', active.suggested_path)}
                >
                  <IconLock size={14} />
                  <span>Approve &amp; Lock (l)</span>
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busyId === active.id}
                  onClick={() => void act(active, 'dismiss')}
                >
                  <IconX size={14} />
                  <span>Dismiss (d)</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
