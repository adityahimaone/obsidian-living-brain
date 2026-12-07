import React, { useEffect, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { colorForDomain, formatRelativeTime, maturityLabel } from '@/lib/format';
import { Link, useRouter } from '@/lib/router';
import type { CanvasSummary, StudioActivityResponse } from '@/types/brain';
import { DashboardSkeleton, ShimmerBlock } from '@/components/Skeletons';
import { DeviceSyncPanel } from '@/components/DeviceSyncPanel';
import { UiButton, UiField, UiFieldLabel, UiInput } from '@/components/ui';
import {
  IconCanvas,
  IconGlobe,
  IconGraph,
  IconLock,
  IconPlus,
  IconStar,
  IconTree,
} from '@/components/Icons';

export function HomePage() {
  const {
    auth,
    tree,
    recentNotes,
    recentNotesLoading,
    dataVersion,
    pushToast,
    bumpDataVersion,
  } = useBrain();
  const { navigate } = useRouter();
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [activity, setActivity] = useState<StudioActivityResponse | null>(null);
  const [triageCount, setTriageCount] = useState<number | null>(null);
  const [proposalCount, setProposalCount] = useState<number | null>(null);
  const [conflictCount, setConflictCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const [captureTitle, setCaptureTitle] = useState('');
  const [captureBody, setCaptureBody] = useState('');
  const [captureBusy, setCaptureBusy] = useState(false);

  const notes = recentNotes.slice(0, 18);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const load = async () => {
      try {
        const [canvasList, act, tr, pr, cf] = await Promise.all([
          brainApi.listCanvases().catch(() => []),
          brainApi.getStudioActivity().catch(() => null),
          brainApi.listTriage().catch(() => []),
          brainApi.listProposals().catch(() => []),
          brainApi.listConflicts().catch(() => []),
        ]);
        if (!cancelled) {
          setCanvases(canvasList);
          setActivity(act);
          setTriageCount(act?.counts?.triage_pending ?? tr.filter((t) => t.status === 'PENDING').length);
          setProposalCount(act?.counts?.proposals_open ?? pr.filter((p) => p.status === 'OPEN').length);
          setConflictCount(act?.counts?.conflicts_open ?? cf.filter((c) => !c.resolved_at).length);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [auth.is_owner, dataVersion]);

  const inboxCount =
    loading && activity === null
      ? null
      : (activity?.counts?.inbox ??
          notes.filter((n) => n.rel_path.startsWith('00-Inbox/')).length);

  const handleQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!captureTitle.trim() && !captureBody.trim()) return;
    setCaptureBusy(true);
    try {
      const title = captureTitle.trim() || `Capture ${new Date().toISOString().slice(0, 16)}`;
      const created = await brainApi.createQuickNote({
        title,
        content: captureBody.trim() || `# ${title}\n`,
        folder: '00-Inbox',
        zone: 'private',
      });
      setCaptureTitle('');
      setCaptureBody('');
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: 'Captured to 00-Inbox/',
        detail: `${created.rel_path || created.title} queued for Jev classification.`,
      });
      if (created.slug) navigate(`/n/${encodeURIComponent(created.slug)}`);
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Quick capture failed',
        detail: err instanceof Error ? err.message : 'Unable to write note',
      });
    } finally {
      setCaptureBusy(false);
    }
  };

  return (
    <div className="page-wrap">
      <header className="dashboard-hero">
        <div className="dashboard-hero-inner">
          <div>
            <div className="eyebrow">Owner Control Plane · Private Vault Locked &amp; Verified</div>
            <h1 className="page-title">Living Brain Dashboard</h1>
            <p className="page-subtitle">
              Canonical Markdown vault indexed in SQLite WAL, classified by Jev System-1, and synced
              sub-50ms across your Tailscale device mesh.
            </p>
          </div>
          <div className="dashboard-hero-actions">
            <Link to="/tree" className="btn">
              <IconTree size={14} />
              <span>Explore Tree</span>
            </Link>
            <Link to="/graph" className="btn">
              <IconGraph size={14} />
              <span>Open Graph</span>
            </Link>
            {canvases[0] && (
              <Link to={`/canvas/${encodeURIComponent(canvases[0].slug)}`} className="btn">
                <IconCanvas size={14} />
                <span>Canvas</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      {loading && !activity && recentNotesLoading && notes.length === 0 ? (
        <DashboardSkeleton />
      ) : (
        <>
          <div className="grid-stats">
            <Link to="/studio/triage" className="stat-card">
              <span className="stat-label">00-Inbox</span>
              <span className="stat-value tabular">{inboxCount ?? '—'}</span>
              <span className="stat-hint">Unfiled notes awaiting Jev</span>
            </Link>
            <Link to="/studio/triage" className="stat-card">
              <span className="stat-label">Pending Triage</span>
              <span
                className="stat-value tabular"
                style={{ color: (triageCount ?? 0) > 0 ? 'var(--accent)' : undefined }}
              >
                {triageCount ?? '—'}
              </span>
              <span className="stat-hint">Confidence &lt; 0.85 or sensitive</span>
            </Link>
            <Link to="/studio/agents" className="stat-card">
              <span className="stat-label">Open Proposals</span>
              <span
                className="stat-value tabular"
                style={{ color: (proposalCount ?? 0) > 0 ? 'var(--warn)' : undefined }}
              >
                {proposalCount ?? '—'}
              </span>
              <span className="stat-hint">Agent diffs on human notes</span>
            </Link>
            <Link to="/studio/conflicts" className="stat-card">
              <span className="stat-label">Conflict Forks</span>
              <span
                className="stat-value tabular"
                style={{ color: (conflictCount ?? 0) > 0 ? 'var(--danger)' : undefined }}
              >
                {conflictCount ?? '—'}
              </span>
              <span className="stat-hint">_system/_conflicts/*.conflict.md</span>
            </Link>
          </div>

          {/* Per-Device Live Sync Progress & Telemetry */}
          <div style={{ marginBottom: 24 }}>
            <DeviceSyncPanel />
          </div>
        </>
      )}

      <section className="panel" style={{ marginBottom: 28 }}>
        <div className="panel-head">
          <h2 className="panel-title">Quick Capture → 00-Inbox/</h2>
          <span className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
            Auto-triggers Jev Choice / Score / Noul
          </span>
        </div>
        <form
          onSubmit={handleQuickCapture}
          style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
        >
          <UiField name="capture-title">
            <UiFieldLabel>Note Title</UiFieldLabel>
            <UiInput
              placeholder="e.g. Cloudflare Origin TLS renewal checklist"
              value={captureTitle}
              onValueChange={setCaptureTitle}
            />
          </UiField>
          <UiField name="capture-body">
            <UiFieldLabel>Markdown Body</UiFieldLabel>
            <textarea
              className="textarea-field mono"
              placeholder="Write Markdown, [[wikilinks]], or #tags — drops straight into 00-Inbox/..."
              value={captureBody}
              onChange={(e) => setCaptureBody(e.target.value)}
            />
          </UiField>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="pill pill-private">
              <IconLock size={11} />
              zone: private (default-deny)
            </span>
            <UiButton type="submit" variant="primary" disabled={captureBusy}>
              <IconPlus size={14} />
              <span>{captureBusy ? 'Saving...' : 'Capture to Inbox'}</span>
            </UiButton>
          </div>
        </form>
      </section>

      {tree && tree.roots.length > 0 && (
        <section style={{ marginBottom: 28 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
            <div className="eyebrow" style={{ marginBottom: 0 }}>
              Featured Tree Domains ({tree.roots.length})
            </div>
            <Link to="/tree" className="mono" style={{ fontSize: 12, color: 'var(--accent)' }}>
              Open full D3 tree →
            </Link>
          </div>
          <div className="grid-domains">
            {tree.roots.map((root) => {
              const dot = colorForDomain(root.id, root.color);
              return (
                <Link key={root.id} to="/tree" className="domain-card">
                  <div className="domain-card-head">
                    <div className="domain-card-title">
                      <span className="domain-dot" style={{ background: dot, width: 9, height: 9 }} />
                      <span>{root.label}</span>
                    </div>
                    <span className="pill tabular">{root.note_count}</span>
                  </div>
                  {root.description && <p className="domain-card-desc">{root.description}</p>}
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
                    {root.children.slice(0, 3).map((ch) => (
                      <span key={ch.id} className="pill">
                        {ch.label} · {ch.note_count}
                      </span>
                    ))}
                    {root.avg_maturity != null && (
                      <span className="pill tabular">
                        <IconStar size={11} />
                        {root.avg_maturity.toFixed(1)}
                      </span>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Recent Vault Notes</h2>
          <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
            {notes.length} shown
          </span>
        </div>

        {(loading || recentNotesLoading) && notes.length === 0 ? (
          <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
            <ShimmerBlock height={16} width="52%" />
            <ShimmerBlock height={16} width="68%" />
            <ShimmerBlock height={16} width="46%" />
          </div>
        ) : notes.length === 0 ? (
          <div className="empty-state">No notes indexed yet.</div>
        ) : (
          <div className="note-list">
            {notes.map((note) => (
              <Link
                key={note.id || note.slug}
                to={`/n/${encodeURIComponent(note.slug)}`}
                className="note-list-row"
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      className="domain-dot"
                      style={{ background: colorForDomain(note.tree_path) }}
                    />
                    <span className="note-row-title">{note.title}</span>
                  </div>
                  {note.excerpt && (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--ink-2)',
                        marginTop: 3,
                        paddingLeft: 16,
                      }}
                    >
                      {note.excerpt}
                    </div>
                  )}
                </div>
                <div className="note-row-meta tabular">
                  {note.tree_path && <span className="pill">{note.tree_path}</span>}
                  {note.maturity != null && (
                    <span className="pill" title={maturityLabel(note.maturity)}>
                      M{note.maturity.toFixed(1)}
                    </span>
                  )}
                  <span className={`pill ${note.security_zone === 'public' ? 'pill-public' : 'pill-private'}`}>
                    {note.security_zone === 'public' ? <IconGlobe size={11} /> : <IconLock size={11} />}
                    {note.security_zone}
                  </span>
                  <span className="mono">{formatRelativeTime(note.updated_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
