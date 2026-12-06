import React, { useEffect, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { colorForDomain, formatRelativeTime, maturityLabel } from '@/lib/format';
import { Link, useRouter } from '@/lib/router';
import type { CanvasSummary, NoteSummary, StudioActivityResponse } from '@/types/brain';
import { IconCanvas, IconGlobe, IconGraph, IconLock, IconPlus, IconTree } from '@/components/Icons';

export function HomePage() {
  const { auth, tree, dataVersion, pushToast, bumpDataVersion } = useBrain();
  const { navigate } = useRouter();
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [activity, setActivity] = useState<StudioActivityResponse | null>(null);
  const [triageCount, setTriageCount] = useState<number | null>(null);
  const [proposalCount, setProposalCount] = useState<number | null>(null);
  const [conflictCount, setConflictCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  // Quick capture state (Owner only)
  const [captureTitle, setCaptureTitle] = useState('');
  const [captureBody, setCaptureBody] = useState('');
  const [captureBusy, setCaptureBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const load = async () => {
      try {
        if (auth.is_owner) {
          const [noteList, canvasList, act, tr, pr, cf] = await Promise.all([
            brainApi.listNotes({ limit: 18 }),
            brainApi.listCanvases().catch(() => []),
            brainApi.getStudioActivity().catch(() => null),
            brainApi.listTriage().catch(() => []),
            brainApi.listProposals().catch(() => []),
            brainApi.listConflicts().catch(() => []),
          ]);
          if (!cancelled) {
            setNotes(noteList);
            setCanvases(canvasList);
            setActivity(act);
            setTriageCount(act?.counts?.triage_pending ?? tr.filter((t) => t.status === 'PENDING').length);
            setProposalCount(act?.counts?.proposals_open ?? pr.filter((p) => p.status === 'OPEN').length);
            setConflictCount(act?.counts?.conflicts_open ?? cf.filter((c) => !c.resolved_at).length);
          }
        } else {
          const [noteList, canvasList] = await Promise.all([
            brainApi.listNotes({ limit: 18 }),
            brainApi.listCanvases().catch(() => []),
          ]);
          if (!cancelled) {
            setNotes(noteList);
            setCanvases(canvasList);
            setActivity(null);
            setTriageCount(null);
            setProposalCount(null);
            setConflictCount(null);
          }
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
      <div className="page-header">
        <div>
          <div className="eyebrow">
            {auth.is_owner ? 'Owner Control Plane · Private + Public Vault' : 'Public Digital Garden · Zero-Leak Read Only'}
          </div>
          <h1 className="page-title">
            {auth.is_owner ? 'Living Brain Dashboard' : 'Living Knowledge Garden'}
          </h1>
          <p className="page-subtitle">
            {auth.is_owner
              ? 'Canonical Markdown vault indexed in SQLite WAL, classified by Jev System-1, and synced sub-50ms over Tailscale.'
              : 'Evergreen architecture notes, engineering playbooks, and spatial knowledge trees published selectively from the canonical vault.'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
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

      {auth.is_owner && (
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

          <section className="panel" style={{ marginBottom: 28 }}>
            <div className="panel-head">
              <h2 className="panel-title">Quick Capture → 00-Inbox/</h2>
              <span className="mono" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                Auto-triggers Jev Choice / Score / Noul
              </span>
            </div>
            <form
              onSubmit={handleQuickCapture}
              style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <input
                type="text"
                className="input-field"
                placeholder="Note title (e.g. Cloudflare Origin TLS renewal checklist)"
                value={captureTitle}
                onChange={(e) => setCaptureTitle(e.target.value)}
              />
              <textarea
                className="textarea-field mono"
                placeholder="Write Markdown, [[wikilinks]], or #tags — drops straight into 00-Inbox/..."
                value={captureBody}
                onChange={(e) => setCaptureBody(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="pill pill-private">
                  <IconLock size={11} />
                  zone: private (default-deny)
                </span>
                <button type="submit" className="btn btn-primary" disabled={captureBusy}>
                  <IconPlus size={14} />
                  <span>{captureBusy ? 'Saving...' : 'Capture to Inbox'}</span>
                </button>
              </div>
            </form>
          </section>
        </>
      )}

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
                      <span className="pill tabular">★ {root.avg_maturity.toFixed(1)}</span>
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
          <h2 className="panel-title">
            {auth.is_owner ? 'Recent Vault Notes' : 'Recent Public Garden Notes'}
          </h2>
          <span className="mono tabular" style={{ fontSize: 11, color: 'var(--ink-3)' }}>
            {notes.length} shown
          </span>
        </div>

        {loading && notes.length === 0 ? (
          <div className="empty-state">Loading notes from braind...</div>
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
