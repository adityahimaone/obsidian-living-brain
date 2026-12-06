import { useCallback, useEffect, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { formatRelativeTime } from '@/lib/format';
import { Link } from '@/lib/router';
import type { StagedProposal, StudioActivityResponse } from '@/types/brain';
import { DitherSkeleton } from '@/components/DitherSurface';
import { UiButton, UiTabs, UiTabsList, UiTabsPanel, UiTabsTab } from '@/components/ui';
import { IconBot, IconCheck, IconGit, IconUndo, IconX } from '@/components/Icons';

function UnifiedDiffViewer({ diff }: { diff: string }) {
  const lines = diff.split(/\r?\n/);
  return (
    <div className="diff-view">
      {lines.map((line, i) => {
        const cls =
          line.startsWith('+') && !line.startsWith('+++')
            ? 'add'
            : line.startsWith('-') && !line.startsWith('---')
              ? 'del'
              : line.startsWith('@@')
                ? 'hunk'
                : '';
        return (
          <div key={i} className={`diff-line ${cls}`}>
            {line || ' '}
          </div>
        );
      })}
    </div>
  );
}

export default function StudioAgentsPage() {
  const { auth, sseEvents, sseStatus, dataVersion, pushToast, bumpDataVersion } = useBrain();
  const [proposals, setProposals] = useState<StagedProposal[]>([]);
  const [activity, setActivity] = useState<StudioActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!auth.is_owner) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [props, act] = await Promise.all([
        brainApi.listProposals(),
        brainApi.getStudioActivity(),
      ]);
      setProposals(props);
      setActivity(act);
    } finally {
      setLoading(false);
    }
  }, [auth.is_owner]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const handleProposal = async (id: string, decision: 'approve' | 'reject') => {
    setBusyId(id);
    try {
      await brainApi.decideProposal(id, decision);
      setProposals((prev) =>
        prev.map((p) =>
          p.id === id ? { ...p, status: decision === 'approve' ? 'APPROVED' : 'REJECTED' } : p,
        ),
      );
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: decision === 'approve' ? 'Proposal applied to vault' : 'Proposal rejected',
        detail: `Proposal ${id.slice(0, 8)} ${decision === 'approve' ? 'merged & committed.' : 'closed.'}`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Proposal action failed',
        detail: err instanceof Error ? err.message : 'Unable to update proposal',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRevert = async (sha: string, shortSha: string) => {
    setBusyId(sha);
    try {
      await brainApi.revertCommit(sha);
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: `Reverted commit ${shortSha}`,
        detail: 'Canonical vault restored via Git Historian.',
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Git revert failed',
        detail: err instanceof Error ? err.message : 'Unable to revert commit',
      });
    } finally {
      setBusyId(null);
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

  const openProposals = proposals.filter((p) => p.status === 'OPEN');

  return (
    <div className="page-wrap">
      <div className="page-header">
        <div>
          <div className="eyebrow">Owner Studio · MCP &amp; Git Historian</div>
          <h1 className="page-title">Agent Memory Inspector</h1>
          <p className="page-subtitle">
            Inspect live SSE vault telemetry, review staged diffs proposed against human-authored
            notes, and revert any Git Historian commit in one click.
          </p>
        </div>
        <div className="sse-pill">
          <span className={`status-dot ${sseStatus}`} />
          <span>SSE Stream: {sseStatus}</span>
        </div>
      </div>

      <UiTabs defaultValue="proposals">
        <UiTabsList aria-label="Agent Studio sections" style={{ marginBottom: 18 }}>
          <UiTabsTab value="proposals">
            <IconBot size={13} />
            <span>Staged Proposals ({openProposals.length})</span>
          </UiTabsTab>
          <UiTabsTab value="audit">
            <span>Live SSE &amp; Audit ({sseEvents.length + (activity?.audit_log.length ?? 0)})</span>
          </UiTabsTab>
          <UiTabsTab value="git">
            <IconGit size={13} />
            <span>Git Commits ({activity?.commits.length ?? 0})</span>
          </UiTabsTab>
        </UiTabsList>

        <UiTabsPanel value="proposals">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Staged Proposals ({openProposals.length} open)</h2>
              <span className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                Human-note edits require explicit approval
              </span>
            </div>

            {loading && proposals.length === 0 ? (
              <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <DitherSkeleton height={16} width="45%" />
                <DitherSkeleton height={64} width="100%" />
              </div>
            ) : proposals.length === 0 ? (
              <div className="empty-state">No staged agent proposals.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                {proposals.map((prop) => (
                  <div
                    key={prop.id}
                    style={{
                      padding: 18,
                      borderBottom: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span className="pill pill-accent">
                            <IconBot size={11} />
                            agent:{prop.agent_id}
                          </span>
                          <span
                            className={`pill ${
                              prop.status === 'OPEN'
                                ? 'pill-warn'
                                : prop.status === 'APPROVED'
                                  ? 'pill-public'
                                  : 'pill-danger'
                            }`}
                          >
                            {prop.status}
                          </span>
                          <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                            base:{prop.base_sha256.slice(0, 10)} · {formatRelativeTime(prop.created_at)}
                          </span>
                        </div>
                        <h3 style={{ margin: '6px 0 2px', fontSize: 16 }}>
                          {prop.target_slug ? (
                            <Link to={`/n/${encodeURIComponent(prop.target_slug)}`}>
                              {prop.target_title || prop.target_path || prop.target_note_id}
                            </Link>
                          ) : (
                            prop.target_title || prop.target_path || prop.target_note_id
                          )}
                        </h3>
                        <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>{prop.rationale}</div>
                      </div>

                      {prop.status === 'OPEN' && (
                        <div style={{ display: 'flex', gap: 8 }}>
                          <UiButton
                            variant="primary"
                            size="sm"
                            disabled={busyId === prop.id}
                            onClick={() => void handleProposal(prop.id, 'approve')}
                          >
                            <IconCheck size={13} />
                            <span>Approve &amp; Apply</span>
                          </UiButton>
                          <UiButton
                            variant="danger"
                            size="sm"
                            disabled={busyId === prop.id}
                            onClick={() => void handleProposal(prop.id, 'reject')}
                          >
                            <IconX size={13} />
                            <span>Reject</span>
                          </UiButton>
                        </div>
                      )}
                    </div>

                    <UnifiedDiffViewer diff={prop.unified_diff} />
                  </div>
                ))}
              </div>
            )}
          </section>
        </UiTabsPanel>

        <UiTabsPanel value="audit">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Live SSE &amp; Agent Audit Stream</h2>
              <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                {sseEvents.length} live · {activity?.audit_log.length ?? 0} logged
              </span>
            </div>
            <div className="note-list">
              {sseEvents.slice(0, 12).map((ev, i) => (
                <div key={`sse-${ev.id ?? i}`} className="note-list-row">
                  <div>
                    <span className="pill pill-accent" style={{ marginRight: 8 }}>
                      LIVE · {ev.type}
                    </span>
                    <span className="mono" style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                      {JSON.stringify(ev.payload).slice(0, 88)}
                    </span>
                  </div>
                  <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    {formatRelativeTime(ev.timestamp)}
                  </span>
                </div>
              ))}
              {(activity?.audit_log ?? []).map((entry) => (
                <div key={entry.id} className="note-list-row">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                    <span className="pill">{entry.agent_id}</span>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                      {entry.action}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 11.5,
                        color: 'var(--ink-2)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {entry.target_path || '—'}
                    </span>
                  </div>
                  <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    {formatRelativeTime(entry.created_at)}
                  </span>
                </div>
              ))}
              {sseEvents.length === 0 && (activity?.audit_log.length ?? 0) === 0 && (
                <div className="empty-state">No agent activity recorded yet.</div>
              )}
            </div>
          </section>
        </UiTabsPanel>

        <UiTabsPanel value="git">
          <section className="panel">
            <div className="panel-head">
              <h2 className="panel-title">Recent Git Commits</h2>
              <span className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                On-demand git CLI (0 MB idle)
              </span>
            </div>
            <div className="note-list">
              {(activity?.commits ?? []).length === 0 ? (
                <div className="empty-state">No commits listed yet.</div>
              ) : (
                (activity?.commits ?? []).map((commit) => (
                  <div key={commit.sha} className="note-list-row" style={{ alignItems: 'center' }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <IconGit size={13} />
                        <span className="mono" style={{ fontSize: 12, color: 'var(--accent)' }}>
                          {commit.short_sha}
                        </span>
                        <span className="pill">{commit.author}</span>
                      </div>
                      <div style={{ fontSize: 13, marginTop: 4 }}>{commit.message}</div>
                      <div className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)', marginTop: 2 }}>
                        {formatRelativeTime(commit.timestamp)}
                      </div>
                    </div>
                    <UiButton
                      size="sm"
                      disabled={busyId === commit.sha}
                      onClick={() => void handleRevert(commit.sha, commit.short_sha)}
                    >
                      <IconUndo size={12} />
                      <span>Revert</span>
                    </UiButton>
                  </div>
                ))
              )}
            </div>
          </section>
        </UiTabsPanel>
      </UiTabs>
    </div>
  );
}
