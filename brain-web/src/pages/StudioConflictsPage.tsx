import { useCallback, useEffect, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import type { ConflictFork } from '@/types/brain';
import { IconAlert, IconCheck } from '@/components/Icons';

export default function StudioConflictsPage() {
  const { auth, dataVersion, pushToast, bumpDataVersion } = useBrain();
  const [conflicts, setConflicts] = useState<ConflictFork[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [customMode, setCustomMode] = useState(false);
  const [mergedDraft, setMergedDraft] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!auth.is_owner) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await brainApi.listConflicts();
      setConflicts(list);
      setSelectedId((prev) =>
        list.some((c) => c.id === prev) ? prev : list[0]?.id ?? null,
      );
    } finally {
      setLoading(false);
    }
  }, [auth.is_owner]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const active = conflicts.find((c) => c.id === selectedId) ?? conflicts[0] ?? null;

  useEffect(() => {
    setCustomMode(false);
    setMergedDraft(active?.main_content ?? '');
  }, [active?.id, active?.main_content]);

  const resolve = async (resolution: 'keep_main' | 'keep_fork' | 'custom_merge') => {
    if (!active || busy) return;
    setBusy(true);
    try {
      await brainApi.resolveConflict({
        id: active.id,
        resolution,
        merged_content: resolution === 'custom_merge' ? mergedDraft : undefined,
      });
      setConflicts((prev) => prev.filter((c) => c.id !== active.id));
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: 'Conflict fork resolved',
        detail: `Applied ${resolution.replace('_', ' ')} for ${active.original_path}.`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Conflict resolution failed',
        detail: err instanceof Error ? err.message : 'Unable to resolve fork',
      });
    } finally {
      setBusy(false);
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

  return (
    <div className="page-wrap">
      <div className="page-header">
        <div>
          <div className="eyebrow">Owner Studio · Auto-Fork Conflict Law</div>
          <h1 className="page-title">Conflict Fork Resolver</h1>
          <p className="page-subtitle">
            Compare the winning canonical revision against competing edits preserved in{' '}
            <code className="mono">_system/_conflicts/*.conflict.md</code>. Zero silent data loss.
          </p>
        </div>
        <span className="pill tabular">{conflicts.length} open forks</span>
      </div>

      {loading ? (
        <div className="panel empty-state">Loading conflict forks...</div>
      ) : conflicts.length === 0 ? (
        <div className="panel empty-state">
          <IconCheck size={20} />
          <div style={{ fontWeight: 600, marginTop: 8 }}>No Active Conflict Forks</div>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            All synced devices and agents converged cleanly.
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {conflicts.length > 1 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {conflicts.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`btn btn-sm ${active?.id === c.id ? 'btn-primary' : ''}`}
                  onClick={() => setSelectedId(c.id)}
                >
                  <IconAlert size={12} />
                  <span>{c.original_path}</span>
                </button>
              ))}
            </div>
          )}

          {active && (
            <div className="panel" style={{ padding: 18 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 12,
                  flexWrap: 'wrap',
                  marginBottom: 16,
                }}
              >
                <div>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                    Created {formatRelativeTime(active.created_at)} · Competing actor:{' '}
                    <strong>{active.losing_actor}</strong>
                  </div>
                  <h2 className="serif" style={{ margin: '4px 0', fontSize: 22, fontWeight: 500 }}>
                    {active.title || active.original_path}
                  </h2>
                  <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>
                    Fork: {active.fork_path}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy}
                    onClick={() => void resolve('keep_main')}
                  >
                    Keep Main
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => void resolve('keep_fork')}
                  >
                    Keep Fork
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${customMode ? 'btn-accent' : ''}`}
                    onClick={() => setCustomMode((m) => !m)}
                  >
                    {customMode ? 'Hide Custom Merge' : 'Custom Merge'}
                  </button>
                </div>
              </div>

              <div className="conflict-grid">
                <div className="conflict-box">
                  <div className="editor-pane-head">
                    <span className="editor-pane-label">MAIN (Canonical Winner)</span>
                    <span className="editor-pane-path" title={active.original_path}>
                      {active.original_path}
                    </span>
                  </div>
                  <pre className="conflict-pre">{active.main_content}</pre>
                </div>

                <div className="conflict-box">
                  <div className="editor-pane-head">
                    <span className="editor-pane-label">FORK ({active.losing_actor})</span>
                    <span
                      className="editor-pane-path"
                      title={active.fork_path}
                    >
                      {active.fork_path.split('/').pop()}
                    </span>
                  </div>
                  <pre className="conflict-pre">{active.fork_content}</pre>
                </div>
              </div>

              {customMode && (
                <div style={{ marginTop: 16 }}>
                  <div className="eyebrow">Custom Merged Markdown</div>
                  <textarea
                    className="textarea-field mono"
                    style={{ minHeight: 220 }}
                    value={mergedDraft}
                    onChange={(e) => setMergedDraft(e.target.value)}
                  />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setMergedDraft(`${active.main_content}\n\n---\n\n${active.fork_content}`)
                      }
                    >
                      Combine Both
                    </button>
                    <button
                      type="button"
                      className="btn btn-accent btn-sm"
                      disabled={busy}
                      onClick={() => void resolve('custom_merge')}
                    >
                      Save Custom Merge
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
