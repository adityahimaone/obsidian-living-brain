import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { ApiError, brainApi } from '@/lib/api';
import {
  colorForDomain,
  formatRelativeTime,
  maturityLabel,
  renderQuickMarkdownPreview,
} from '@/lib/format';
import { Link, useRouter } from '@/lib/router';
import type { NoteDetail } from '@/types/brain';
import { LocalMiniGraph } from '@/components/LocalMiniGraph';
import { useLazyNoteEnhancers } from '@/components/LazyNoteEnhancers';
import { MoveNoteDialog, RenameNoteDialog, TrashNoteDialog } from '@/components/NoteActionModals';
import { NoteReaderSkeleton } from '@/components/Skeletons';
import {
  IconBot,
  IconEdit,
  IconFolderMove,
  IconGlobe,
  IconLock,
  IconRename,
  IconSave,
  IconSpark,
  IconTrash,
  IconX,
} from '@/components/Icons';

const CodeMirrorEditor = lazy(() => import('@/components/CodeMirrorEditor'));

export function NotePage({ slug }: { slug: string }) {
  const {
    auth,
    theme,
    dataVersion,
    pushToast,
    dismissToast,
    bumpDataVersion,
    refreshTrashCount,
    setTrashCount,
    optimisticRemove,
  } = useBrain();
  const { navigate, search, ssrNote, clearSsrNote } = useRouter();
  const [note, setNote] = useState<NoteDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  // Edit mode state
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [zoneBusy, setZoneBusy] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);

  const proseRef = useRef<HTMLDivElement | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);

  const matchingSsr = ssrNote && ssrNote.slug === slug ? ssrNote : null;

  useEffect(() => {
    let cancelled = false;
    setNotFound(false);
    setEditing(false);
    if (!matchingSsr) setLoading(true);

    const wantsEdit = new URLSearchParams(search).get('edit') === '1';
    brainApi
      .getNote(slug)
      .then((data) => {
        if (cancelled) return;
        setNote(data);
        setDraft(data.raw_markdown ?? '');
        if (wantsEdit && auth.is_owner) setEditing(true);
        document.title = `${data.title} — Living Brain`;
        if (matchingSsr) clearSsrNote();
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          setNotFound(true);
          setNote(null);
        } else {
          pushToast({
            kind: 'error',
            title: 'Failed to load note',
            detail: err instanceof Error ? err.message : 'Network error',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, auth.is_owner, dataVersion]);

  const renderedHtml = note?.rendered_html || matchingSsr?.html || '';
  const livePreviewHtml = useMemo(
    () => (editing ? renderQuickMarkdownPreview(draft) : ''),
    [editing, draft],
  );

  useLazyNoteEnhancers(proseRef, `${slug}:${renderedHtml.length}:${theme}`, theme);
  useLazyNoteEnhancers(previewRef, `preview:${livePreviewHtml.length}:${theme}`, theme);

  const handleProseClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const target = (e.target as HTMLElement | null)?.closest('a');
      if (!target) return;
      const dataSlug = target.getAttribute('data-slug');
      const href = target.getAttribute('href') || '';
      if (dataSlug) {
        e.preventDefault();
        navigate(`/n/${encodeURIComponent(dataSlug)}`);
        return;
      }
      if (
        href.startsWith('/n/') ||
        href.startsWith('/browse') ||
        href.startsWith('/tree') ||
        href.startsWith('/graph') ||
        href.startsWith('/canvas/') ||
        href.startsWith('/studio/')
      ) {
        e.preventDefault();
        navigate(href);
      }
    },
    [navigate],
  );

  const handleSave = useCallback(async () => {
    if (!note || saving) return;
    setSaving(true);
    try {
      const result = await brainApi.saveNote(note.slug, {
        content: draft,
        base_sha256: note.content_sha256,
        zone: note.security_zone,
        publish: note.security_zone === 'public',
      });
      if (result.conflict_fork_path) {
        pushToast({
          kind: 'warn',
          title: 'Optimistic lock conflict — auto-forked',
          detail: `Saved competing revision to ${result.conflict_fork_path}. Resolve in Conflicts Studio.`,
        });
      } else {
        pushToast({
          kind: 'success',
          title: 'Saved to Canonical Vault',
          detail: `SHA updated · synced to connected devices.`,
        });
      }
      if (result.note) {
        setNote(result.note);
        setDraft(result.note.raw_markdown ?? draft);
      }
      bumpDataVersion();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        pushToast({
          kind: 'warn',
          title: 'Edit conflict detected (409)',
          detail: 'Another actor modified this note. Fork created in _system/_conflicts/.',
        });
      } else {
        pushToast({
          kind: 'error',
          title: 'Save failed',
          detail: err instanceof Error ? err.message : 'Unable to save note',
        });
      }
    } finally {
      setSaving(false);
    }
  }, [note, draft, saving, pushToast, bumpDataVersion]);

  const handleToggleZone = async () => {
    if (!note || zoneBusy) return;
    const nextZone = note.security_zone === 'public' ? 'private' : 'public';
    setZoneBusy(true);
    try {
      const content = editing ? draft : note.raw_markdown ?? '';
      const result = await brainApi.saveNote(note.slug, {
        content,
        base_sha256: note.content_sha256,
        zone: nextZone,
        publish: nextZone === 'public',
      });
      if (result.note) {
        setNote(result.note);
      } else {
        setNote({ ...note, security_zone: nextZone, publish: nextZone === 'public' });
      }
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: `Zone set to ${nextZone}`,
        detail:
          nextZone === 'public'
            ? 'Note is now visible in Public Garden (subject to secret scanner).'
            : 'Note is now private-only (404 to unauthenticated visitors).',
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Zone toggle failed',
        detail: err instanceof Error ? err.message : 'Unable to update zone',
      });
    } finally {
      setZoneBusy(false);
    }
  };

  const handleClassifyJev = async () => {
    if (!note || classifying) return;
    setClassifying(true);
    try {
      const res = await brainApi.classifyWithJev(note.id || note.slug);
      bumpDataVersion();
      pushToast({
        kind: 'success',
        title: 'Jev System-1 classification complete',
        detail: `Suggested: ${String(res.suggested_path ?? res.tree_path ?? note.tree_path ?? 'queued')} (conf ${
          typeof res.confidence === 'number' ? `${Math.round(res.confidence * 100)}%` : 'updated'
        })`,
      });
    } catch (err) {
      pushToast({
        kind: 'error',
        title: 'Jev classification failed',
        detail: err instanceof Error ? err.message : 'Check Jev daemon status',
      });
    } finally {
      setClassifying(false);
    }
  };

  const handleTrashNote = () => {
    if (!note) return;
    const originalTitle = note.title;
    const targetSlug = note.slug;
    const targetRelPath = note.rel_path;

    // 0 ms optimistic delete: close dialog, prune BrainContext, exit deleted note immediately
    setTrashOpen(false);
    const rollback = optimisticRemove({ paths: [targetRelPath] });
    navigate('/');

    const trashPromise = brainApi.trashNote(targetSlug, 'manual');
    const toastId = pushToast({
      kind: 'info',
      title: 'Moved to Trash',
      detail: `${originalTitle} (recoverable for 30 days).`,
      action: {
        label: 'Undo',
        onClick: async () => {
          try {
            const res = await trashPromise;
            const trashId = res.trashed_item?.id;
            if (!trashId) return;
            const restored = await brainApi.restoreTrashedItem(trashId);
            if (typeof restored.trash_count === 'number') {
              setTrashCount(restored.trash_count);
            }
            bumpDataVersion();
            void refreshTrashCount();
            pushToast({
              kind: 'success',
              title: 'Restored from Trash',
              detail: restored.restored_rel_path || originalTitle,
            });
            if (restored.note?.slug) {
              navigate(`/n/${encodeURIComponent(restored.note.slug)}`);
            }
          } catch (err) {
            pushToast({
              kind: 'error',
              title: 'Undo failed',
              detail: err instanceof Error ? err.message : 'Unable to restore note',
            });
          }
        },
      },
    });

    void trashPromise
      .then((res) => {
        if (typeof res.trash_count === 'number') {
          setTrashCount(res.trash_count);
        }
      })
      .catch((err) => {
        rollback();
        dismissToast(toastId);
        pushToast({
          kind: 'error',
          title: 'Trash failed',
          detail: err instanceof Error ? err.message : 'Unable to move note to Trash — restored.',
        });
      });
  };

  if (notFound) {
    return (
      <div className="page-wrap">
        <div className="panel empty-state">
          <div className="eyebrow">404 · Not Found</div>
          <h1 className="page-title" style={{ fontSize: 26, marginBottom: 8 }}>
            Note unavailable
          </h1>
          <p style={{ color: 'var(--ink-2)', marginBottom: 18 }}>
            The slug <code className="mono">{slug}</code> does not exist in the accessible zone.
          </p>
          <Link to="/" className="btn btn-primary">
            Return Home
          </Link>
        </div>
      </div>
    );
  }

  if (loading && !note && !matchingSsr) {
    return <NoteReaderSkeleton showRail />;
  }

  const displayTitle = note?.title || matchingSsr?.title || slug;
  const displayTreePath = note?.tree_path || matchingSsr?.tree_path || null;

  return (
    <div className={`note-layout ${editing ? 'editing' : ''}`}>
      <article style={{ minWidth: 0 }}>
        <header className="note-header">
          <div className="note-toolbar">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span
                className="domain-dot"
                style={{ background: colorForDomain(displayTreePath), width: 9, height: 9 }}
              />
              <span className="mono" style={{ fontSize: 12, color: 'var(--ink-2)' }}>
                {displayTreePath || '00-Inbox'}
              </span>
              {note?.rel_path && (
                <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                  · {note.rel_path}
                </span>
              )}
            </div>

            {auth.is_owner && note && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={zoneBusy}
                  onClick={handleToggleZone}
                  title="Toggle public / private security zone"
                >
                  {note.security_zone === 'public' ? <IconGlobe size={13} /> : <IconLock size={13} />}
                  <span>{note.security_zone === 'public' ? 'Public' : 'Private'}</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={classifying}
                  onClick={handleClassifyJev}
                >
                  <IconSpark size={13} />
                  <span>{classifying ? 'Classifying...' : 'Classify with Jev'}</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setRenameOpen(true)}
                  title="Rename note and rewrite wikilinks"
                >
                  <IconRename size={13} />
                  <span>Rename</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setMoveOpen(true)}
                  title="Move note to another folder"
                >
                  <IconFolderMove size={13} />
                  <span>Move</span>
                </button>

                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => setTrashOpen(true)}
                  title="Move note to 30-day Trash Bin"
                >
                  <IconTrash size={13} />
                  <span>Trash</span>
                </button>

                {editing ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-accent"
                      disabled={saving}
                      onClick={handleSave}
                    >
                      <IconSave size={13} />
                      <span>{saving ? 'Saving...' : 'Save (⌘S)'}</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setDraft(note.raw_markdown ?? '');
                        setEditing(false);
                      }}
                    >
                      <IconX size={13} />
                      <span>Close Editor</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      setDraft(note.raw_markdown ?? '');
                      setEditing(true);
                    }}
                  >
                    <IconEdit size={13} />
                    <span>Edit</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <h1 className="page-title">{displayTitle}</h1>

          {note && (
            <div className="note-props">
              <span className={`pill ${note.security_zone === 'public' ? 'pill-public' : 'pill-private'}`}>
                {note.security_zone === 'public' ? <IconGlobe size={11} /> : <IconLock size={11} />}
                {note.security_zone}
              </span>
              {note.note_type && <span className="pill">{note.note_type}</span>}
              {note.maturity != null && (
                <span className="pill tabular">
                  Maturity {note.maturity.toFixed(1)} · {maturityLabel(note.maturity)}
                </span>
              )}
              {note.author_type === 'agent' && (
                <span className="pill pill-accent">
                  <IconBot size={11} />
                  agent:{note.author_id}
                </span>
              )}
              {note.jev_confidence != null && (
                <span className="pill tabular">
                  Jev {Math.round(note.jev_confidence * 100)}% {note.jev_locked ? '· locked' : ''}
                </span>
              )}
              {note.tree_facets?.map((facet) => (
                <span key={facet} className="pill">
                  facet:{facet}
                </span>
              ))}
              {note.tags.map((tag) => (
                <span key={tag} className="pill">
                  #{tag}
                </span>
              ))}
              <span className="pill tabular">
                {note.word_count}w · {formatRelativeTime(note.updated_at)}
              </span>
            </div>
          )}
        </header>

        {editing ? (
          <div className="editor-split">
            <div className="editor-pane">
              <div className="editor-pane-head">
                <span>CodeMirror 6 · Markdown</span>
                <span className="tabular">
                  base_sha256: {note?.content_sha256.slice(0, 10) || '—'} · ⌘S to save
                </span>
              </div>
              <Suspense
                fallback={
                  <div style={{ padding: 20, color: 'var(--ink-3)', fontSize: 13 }}>
                    Loading CodeMirror 6 bundle...
                  </div>
                }
              >
                <CodeMirrorEditor
                  value={draft}
                  theme={theme}
                  onChange={setDraft}
                  onSave={handleSave}
                />
              </Suspense>
            </div>

            <div className="editor-pane">
              <div className="editor-pane-head">
                <span>Live OFM Preview</span>
                <span>{draft.split(/\s+/).filter(Boolean).length} words</span>
              </div>
              <div
                ref={previewRef}
                className="ofm-prose"
                style={{ padding: 20, overflowY: 'auto', flex: 1 }}
                onClick={handleProseClick}
                dangerouslySetInnerHTML={{ __html: livePreviewHtml }}
              />
            </div>
          </div>
        ) : loading && !renderedHtml ? (
          <NoteReaderSkeleton showRail={false} />
        ) : (
          <div
            ref={proseRef}
            className="ofm-prose"
            onClick={handleProseClick}
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        )}
      </article>

      {!editing && (
        <aside className="note-rail" aria-label="Note context rail">
          <div className="rail-card">
            <div className="rail-card-head">
              <span>Local Mini-Graph</span>
              <Link to="/graph" style={{ color: 'var(--accent)' }}>
                Full →
              </Link>
            </div>
            <div className="rail-card-body">
              <LocalMiniGraph
                centerTitle={displayTitle}
                centerTreePath={displayTreePath}
                backlinks={note?.backlinks ?? []}
                outgoing={note?.outgoing_links ?? []}
              />
            </div>
          </div>

          {note && note.headings.length > 0 && (
            <div className="rail-card">
              <div className="rail-card-head">
                <span>Table of Contents</span>
                <span className="tabular">{note.headings.length}</span>
              </div>
              <div className="rail-card-body toc-list">
                {note.headings.map((h) => (
                  <a
                    key={`${h.level}-${h.id}`}
                    href={`#${h.id}`}
                    className="toc-link"
                    style={{ paddingLeft: `${Math.max(0, h.level - 2) * 12}px` }}
                  >
                    {h.text}
                  </a>
                ))}
              </div>
            </div>
          )}

          <div className="rail-card">
            <div className="rail-card-head">
              <span>Backlinks</span>
              <span className="tabular">{note?.backlinks.length ?? 0}</span>
            </div>
            <div className="rail-card-body">
              {!note || note.backlinks.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--ink-3)' }}>No incoming wikilinks.</div>
              ) : (
                note.backlinks.map((bl) => (
                  <Link
                    key={bl.slug}
                    to={`/n/${encodeURIComponent(bl.slug)}`}
                    className="backlink-item"
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span
                        className="domain-dot"
                        style={{ background: colorForDomain(bl.tree_path) }}
                      />
                      <span style={{ fontWeight: 500 }}>{bl.title}</span>
                    </div>
                    {bl.tree_path && (
                      <div className="mono" style={{ fontSize: 11, color: 'var(--ink-3)', paddingLeft: 14 }}>
                        {bl.tree_path}
                      </div>
                    )}
                  </Link>
                ))
              )}
            </div>
          </div>

          {note && note.outgoing_links.length > 0 && (
            <div className="rail-card">
              <div className="rail-card-head">
                <span>Outgoing Links</span>
                <span className="tabular">{note.outgoing_links.length}</span>
              </div>
              <div className="rail-card-body">
                {note.outgoing_links.map((ol) => (
                  <Link
                    key={ol.slug}
                    to={`/n/${encodeURIComponent(ol.slug)}`}
                    className="backlink-item"
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span
                        className="domain-dot"
                        style={{ background: colorForDomain(ol.tree_path) }}
                      />
                      <span>{ol.title}</span>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </aside>
      )}
      {note && auth.is_owner && (
        <>
          <RenameNoteDialog
            open={renameOpen}
            onOpenChange={setRenameOpen}
            slug={note.slug}
            currentRelPath={note.rel_path}
            currentTitle={note.title}
            onRenamed={(res) => {
              if (res.slug && res.slug !== note.slug) {
                navigate(`/n/${encodeURIComponent(res.slug)}`, { replace: true });
              }
            }}
          />
          <MoveNoteDialog
            open={moveOpen}
            onOpenChange={setMoveOpen}
            mode="single"
            singleTarget={{ slug: note.slug, relPath: note.rel_path, title: note.title }}
            onMoved={(res) => {
              if (res.newSlug && res.newSlug !== note.slug) {
                navigate(`/n/${encodeURIComponent(res.newSlug)}`, { replace: true });
              }
            }}
          />
          <TrashNoteDialog
            open={trashOpen}
            onOpenChange={setTrashOpen}
            title={note.title}
            relPath={note.rel_path}
            backlinkCount={note.backlinks.length}
            onConfirm={handleTrashNote}
          />
        </>
      )}
    </div>
  );
}
