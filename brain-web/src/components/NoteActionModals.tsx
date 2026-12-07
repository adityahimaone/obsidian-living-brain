import React, { useEffect, useMemo, useState } from 'react';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { slugify } from '@/lib/format';
import { useRouter } from '@/lib/router';
import type { FolderNode, KnowledgeTreeNode, NoteSummary } from '@/types/brain';
import {
  UiAlertDialog,
  UiAlertDialogBackdrop,
  UiAlertDialogClose,
  UiAlertDialogContent,
  UiAlertDialogDescription,
  UiAlertDialogTitle,
  UiButton,
  UiDialog,
  UiDialogBackdrop,
  UiDialogClose,
  UiDialogContent,
  UiDialogDescription,
  UiDialogTitle,
  UiField,
  UiFieldDescription,
  UiFieldLabel,
  UiInput,
  UiSelect,
  type UiSelectOption,
} from '@/components/ui';
import {
  IconAlert,
  IconFolder,
  IconFolderMove,
  IconLoader,
  IconPlus,
  IconRename,
  IconTrash,
  IconX,
} from './Icons';

export function collectFolderPaths(nodes: FolderNode[]): string[] {
  const out: string[] = [];
  const walk = (list: FolderNode[]) => {
    for (const n of list) {
      if (n.path) out.push(n.path);
      if (n.folders.length > 0) walk(n.folders);
    }
  };
  walk(nodes);
  return out;
}

export function collectTreeBranches(
  nodes: KnowledgeTreeNode[],
): Array<{ id: string; label: string; diskDir?: string }> {
  const out: Array<{ id: string; label: string; diskDir?: string }> = [];
  const walk = (list: KnowledgeTreeNode[], prefix = '') => {
    for (const n of list) {
      if (n.id === 'unclassified') continue;
      const fullLabel = prefix ? `${prefix} › ${n.label}` : n.label;
      out.push({ id: n.id, label: fullLabel, diskDir: n.disk_dir });
      if (n.children.length > 0) walk(n.children, fullLabel);
    }
  };
  walk(nodes);
  return out;
}

export function CreateNoteDialog({
  open,
  onOpenChange,
  defaultFolder = '00-Inbox',
  defaultTreePath = null,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultFolder?: string;
  defaultTreePath?: string | null;
  onCreated?: (note: NoteSummary) => void;
}) {
  const { folders, tree, pushToast, bumpDataVersion } = useBrain();
  const { navigate } = useRouter();

  const [title, setTitle] = useState('');
  const [folder, setFolder] = useState(defaultFolder);
  const [treePath, setTreePath] = useState(defaultTreePath ?? '');
  const [body, setBody] = useState('');
  const [zone, setZone] = useState<'private' | 'public'>('private');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const folderOptions = useMemo(() => {
    const base = collectFolderPaths(folders?.folders ?? []);
    const set = new Set<string>(['00-Inbox', ...base]);
    if (defaultFolder) set.add(defaultFolder);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [folders, defaultFolder]);

  const branchOptions = useMemo(() => collectTreeBranches(tree?.roots ?? []), [tree]);
  const branchSelectOptions = useMemo<UiSelectOption<string>[]>(
    () => [
      { value: '__auto__', label: 'Auto-classify / Inbox' },
      ...branchOptions.map((b) => ({
        value: b.id,
        label: `${b.label} (${b.id})`,
      })),
    ],
    [branchOptions],
  );

  useEffect(() => {
    if (open) {
      setTitle('');
      setBody('');
      setFolder(defaultFolder);
      setTreePath(defaultTreePath ?? '');
      setZone('private');
      setError(null);
    }
  }, [open, defaultFolder, defaultTreePath]);

  const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, '');
  const computedSlug = slugify(title.trim() || 'new-note') || 'new-note';
  const previewPath = cleanFolder ? `${cleanFolder}/${computedSlug}.md` : `${computedSlug}.md`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await brainApi.createQuickNote({
        title: title.trim(),
        content: body.trim() || `# ${title.trim()}\n\n`,
        folder: cleanFolder,
        tree_path: treePath.trim() || null,
        rel_path: previewPath,
        zone,
      });
      bumpDataVersion();
      onOpenChange(false);
      pushToast({
        kind: 'success',
        title: 'Note created',
        detail: created.rel_path || previewPath,
      });
      if (onCreated) {
        onCreated(created);
      } else if (created.slug) {
        navigate(`/n/${encodeURIComponent(created.slug)}?edit=1`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create note');
    } finally {
      setBusy(false);
    }
  };

  return (
    <UiDialog open={open} onOpenChange={onOpenChange}>
      <UiDialogBackdrop />
      <UiDialogContent className="crud-dialog">
        <div className="panel-head">
          <div>
            <UiDialogTitle className="panel-title crud-dialog-title">
              <IconPlus size={14} />
              <span>New Vault Note</span>
            </UiDialogTitle>
            <UiDialogDescription className="crud-dialog-desc">
              Creates a canonical Markdown file in your vault and syncs it across devices.
            </UiDialogDescription>
          </div>
          <UiDialogClose className="icon-btn" aria-label="Close new note dialog">
            <IconX size={14} />
          </UiDialogClose>
        </div>

        <form onSubmit={handleSubmit} className="crud-dialog-body">
          <UiField name="new-note-title">
            <UiFieldLabel>Title</UiFieldLabel>
            <UiInput
              value={title}
              onValueChange={setTitle}
              placeholder="e.g. TWK Integritas Ringkasan"
              autoFocus
              disabled={busy}
            />
          </UiField>

          <UiField name="new-note-folder">
            <UiFieldLabel>Target Folder</UiFieldLabel>
            <input
              type="text"
              list="vault-folder-datalist"
              className="input-field mono"
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder="00-Inbox (or leave empty for vault root)"
              disabled={busy}
            />
            <datalist id="vault-folder-datalist">
              {folderOptions.map((fp) => (
                <option key={fp} value={fp} />
              ))}
            </datalist>
            <UiFieldDescription>
              Path preview: <code className="mono">{previewPath}</code>
            </UiFieldDescription>
          </UiField>

          {branchOptions.length > 0 && (
            <UiField name="new-note-branch">
              <UiFieldLabel>Knowledge Tree Branch (optional)</UiFieldLabel>
              <UiSelect
                value={treePath || '__auto__'}
                onValueChange={(next) => setTreePath(next === '__auto__' ? '' : next)}
                options={branchSelectOptions}
                disabled={busy}
                aria-label="Knowledge Tree Branch"
                className="crud-select-full"
              />
            </UiField>
          )}

          <UiField name="new-note-body">
            <UiFieldLabel>Initial Content (optional)</UiFieldLabel>
            <textarea
              className="textarea-field"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Start writing Markdown, [[wikilinks]], or leave blank..."
              disabled={busy}
            />
          </UiField>

          <div className="crud-inline-row">
            <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
              Security Zone
            </span>
            <div className="zone-filter-row" style={{ width: 168 }}>
              {(['private', 'public'] as const).map((z) => (
                <button
                  key={z}
                  type="button"
                  className={`seg-btn ${zone === z ? 'active' : ''}`}
                  onClick={() => setZone(z)}
                  disabled={busy}
                >
                  {z[0].toUpperCase() + z.slice(1)}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="lock-inline-notice is-error" role="alert">
              <IconAlert size={14} className="lock-notice-icon" />
              <span>{error}</span>
            </div>
          )}

          <div className="crud-dialog-footer">
            <UiDialogClose className="btn">Cancel</UiDialogClose>
            <UiButton type="submit" variant="primary" disabled={busy || !title.trim()}>
              {busy ? <IconLoader size={13} /> : <IconPlus size={13} />}
              <span>{busy ? 'Creating...' : 'Create & Open'}</span>
            </UiButton>
          </div>
        </form>
      </UiDialogContent>
    </UiDialog>
  );
}

export function RenameNoteDialog({
  open,
  onOpenChange,
  slug,
  currentRelPath,
  currentTitle,
  onRenamed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  slug: string;
  currentRelPath: string;
  currentTitle?: string;
  onRenamed?: (res: { new_rel_path: string; slug: string; rewritten_links_count: number }) => void;
}) {
  const { pushToast, bumpDataVersion } = useBrain();
  const [newPath, setNewPath] = useState(currentRelPath);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setNewPath(currentRelPath);
      setError(null);
    }
  }, [open, currentRelPath]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newPath.trim().replace(/^\/+/, '');
    if (!cleaned || cleaned === currentRelPath || busy) return;
    const normalized = cleaned.endsWith('.md') || cleaned.endsWith('.canvas') ? cleaned : `${cleaned}.md`;
    setBusy(true);
    setError(null);
    try {
      const res = await brainApi.renameNote(slug, normalized);
      bumpDataVersion();
      onOpenChange(false);
      pushToast({
        kind: 'success',
        title: 'Note renamed',
        detail: `${res.new_rel_path}${
          res.rewritten_links_count > 0
            ? ` · ${res.rewritten_links_count} wikilink${res.rewritten_links_count === 1 ? '' : 's'} updated`
            : ''
        }`,
      });
      onRenamed?.({
        new_rel_path: res.new_rel_path,
        slug: res.slug,
        rewritten_links_count: res.rewritten_links_count,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rename note');
    } finally {
      setBusy(false);
    }
  };

  return (
    <UiDialog open={open} onOpenChange={onOpenChange}>
      <UiDialogBackdrop />
      <UiDialogContent className="crud-dialog">
        <div className="panel-head">
          <div>
            <UiDialogTitle className="panel-title crud-dialog-title">
              <IconRename size={14} />
              <span>Rename Note</span>
            </UiDialogTitle>
            <UiDialogDescription className="crud-dialog-desc">
              {currentTitle || currentRelPath} — path-qualified wikilinks are rewritten atomically.
            </UiDialogDescription>
          </div>
          <UiDialogClose className="icon-btn" aria-label="Close rename dialog">
            <IconX size={14} />
          </UiDialogClose>
        </div>

        <form onSubmit={handleSubmit} className="crud-dialog-body">
          <UiField name="rename-rel-path">
            <UiFieldLabel>Relative Vault Path</UiFieldLabel>
            <UiInput
              value={newPath}
              onValueChange={setNewPath}
              className="mono"
              placeholder="Folder/new-filename.md"
              autoFocus
              disabled={busy}
            />
            <UiFieldDescription>
              Current: <code className="mono">{currentRelPath}</code>
            </UiFieldDescription>
          </UiField>

          {error && (
            <div className="lock-inline-notice is-error" role="alert">
              <IconAlert size={14} className="lock-notice-icon" />
              <span>{error}</span>
            </div>
          )}

          <div className="crud-dialog-footer">
            <UiDialogClose className="btn">Cancel</UiDialogClose>
            <UiButton
              type="submit"
              variant="primary"
              disabled={busy || !newPath.trim() || newPath.trim() === currentRelPath}
            >
              {busy ? <IconLoader size={13} /> : <IconRename size={13} />}
              <span>{busy ? 'Renaming...' : 'Rename Note'}</span>
            </UiButton>
          </div>
        </form>
      </UiDialogContent>
    </UiDialog>
  );
}

export function MoveNoteDialog({
  open,
  onOpenChange,
  mode,
  singleTarget,
  bulkPaths,
  onMoved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'single' | 'bulk';
  singleTarget?: { slug: string; relPath: string; title?: string };
  bulkPaths?: string[];
  onMoved?: (result: { newSlug?: string; movedCount: number; targetDir: string }) => void;
}) {
  const { folders, pushToast, bumpDataVersion } = useBrain();
  const [folderFilter, setFolderFilter] = useState('');
  const [targetDir, setTargetDir] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const allFolders = useMemo(() => {
    const list = collectFolderPaths(folders?.folders ?? []);
    return Array.from(new Set(['00-Inbox', ...list])).sort((a, b) => a.localeCompare(b));
  }, [folders]);

  const filteredFolders = useMemo(() => {
    const q = folderFilter.trim().toLowerCase();
    if (!q) return allFolders;
    return allFolders.filter((f) => f.toLowerCase().includes(q));
  }, [allFolders, folderFilter]);

  useEffect(() => {
    if (open) {
      setFolderFilter('');
      if (mode === 'single' && singleTarget) {
        const parts = singleTarget.relPath.split('/');
        parts.pop();
        setTargetDir(parts.join('/'));
      } else {
        setTargetDir('');
      }
      setError(null);
    }
  }, [open, mode, singleTarget]);

  const count = mode === 'single' ? 1 : (bulkPaths?.length ?? 0);

  const handleMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || count === 0) return;
    const cleanDir = targetDir.trim().replace(/^\/+|\/+$/g, '');
    setBusy(true);
    setError(null);
    try {
      if (mode === 'single' && singleTarget) {
        const fileName = singleTarget.relPath.split('/').pop() || `${singleTarget.slug}.md`;
        const newRelPath = cleanDir ? `${cleanDir}/${fileName}` : fileName;
        if (newRelPath === singleTarget.relPath) {
          onOpenChange(false);
          return;
        }
        const res = await brainApi.renameNote(singleTarget.slug, newRelPath);
        bumpDataVersion();
        onOpenChange(false);
        pushToast({
          kind: 'success',
          title: 'Note moved',
          detail: `Moved to ${cleanDir || 'Vault Root'}${
            res.rewritten_links_count > 0
              ? ` · ${res.rewritten_links_count} wikilinks updated`
              : ''
          }`,
        });
        onMoved?.({ newSlug: res.slug, movedCount: 1, targetDir: cleanDir });
      } else if (bulkPaths && bulkPaths.length > 0) {
        const res = await brainApi.bulkMove(bulkPaths, cleanDir);
        bumpDataVersion();
        onOpenChange(false);
        pushToast({
          kind: res.failed.length > 0 ? 'warn' : 'success',
          title: `Moved ${res.moved_count} note${res.moved_count === 1 ? '' : 's'}`,
          detail:
            res.failed.length > 0
              ? `${res.failed.length} failed · destination: ${cleanDir || 'Vault Root'}`
              : `Destination: ${cleanDir || 'Vault Root'} · synced to devices.`,
        });
        onMoved?.({ movedCount: res.moved_count, targetDir: cleanDir });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to move note(s)');
    } finally {
      setBusy(false);
    }
  };

  return (
    <UiDialog open={open} onOpenChange={onOpenChange}>
      <UiDialogBackdrop />
      <UiDialogContent className="crud-dialog">
        <div className="panel-head">
          <div>
            <UiDialogTitle className="panel-title crud-dialog-title">
              <IconFolderMove size={14} />
              <span>
                {mode === 'single'
                  ? 'Move Note to Folder'
                  : `Move ${count} Selected Note${count === 1 ? '' : 's'}`}
              </span>
            </UiDialogTitle>
            <UiDialogDescription className="crud-dialog-desc">
              {mode === 'single' && singleTarget
                ? singleTarget.title || singleTarget.relPath
                : 'Choose a destination folder in your Obsidian vault.'}
            </UiDialogDescription>
          </div>
          <UiDialogClose className="icon-btn" aria-label="Close move dialog">
            <IconX size={14} />
          </UiDialogClose>
        </div>

        <form onSubmit={handleMove} className="crud-dialog-body">
          <UiField name="move-target-dir">
            <UiFieldLabel>Destination Folder Path</UiFieldLabel>
            <UiInput
              value={targetDir}
              onValueChange={setTargetDir}
              className="mono"
              placeholder="Leave empty for Vault Root, or enter folder path..."
              disabled={busy}
            />
          </UiField>

          <div className="crud-folder-picker">
            <input
              type="search"
              className="sidebar-filter-input"
              placeholder="Filter existing folders..."
              value={folderFilter}
              onChange={(e) => setFolderFilter(e.target.value)}
              aria-label="Filter destination folders"
            />
            <div className="crud-folder-list" role="listbox" aria-label="Vault folders">
              <button
                type="button"
                className={`crud-folder-option ${targetDir === '' ? 'active' : ''}`}
                onClick={() => setTargetDir('')}
              >
                <IconFolder size={13} />
                <span className="mono">/ (Vault Root)</span>
              </button>
              {filteredFolders.map((fp) => (
                <button
                  key={fp}
                  type="button"
                  className={`crud-folder-option ${targetDir === fp ? 'active' : ''}`}
                  onClick={() => setTargetDir(fp)}
                >
                  <IconFolder size={13} />
                  <span className="mono">{fp}</span>
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="lock-inline-notice is-error" role="alert">
              <IconAlert size={14} className="lock-notice-icon" />
              <span>{error}</span>
            </div>
          )}

          <div className="crud-dialog-footer">
            <UiDialogClose className="btn">Cancel</UiDialogClose>
            <UiButton type="submit" variant="primary" disabled={busy || count === 0}>
              {busy ? <IconLoader size={13} /> : <IconFolderMove size={13} />}
              <span>{busy ? 'Moving...' : `Move ${count > 1 ? `(${count})` : 'Here'}`}</span>
            </UiButton>
          </div>
        </form>
      </UiDialogContent>
    </UiDialog>
  );
}

export function TrashNoteDialog({
  open,
  onOpenChange,
  title,
  relPath,
  backlinkCount = 0,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  relPath: string;
  backlinkCount?: number;
  busy?: boolean;
  onConfirm: () => Promise<void> | void;
}) {
  return (
    <UiAlertDialog open={open} onOpenChange={onOpenChange}>
      <UiAlertDialogBackdrop />
      <UiAlertDialogContent className="crud-dialog crud-dialog-compact">
        <div className="panel-head">
          <div>
            <UiAlertDialogTitle className="panel-title crud-dialog-title">
              <IconTrash size={14} />
              <span>Move to Trash (30-Day Bin)</span>
            </UiAlertDialogTitle>
            <UiAlertDialogDescription className="crud-dialog-desc">
              Soft-deletes into <code className="mono">_system/_trash/</code> and syncs removal to
              connected devices. Recoverable for 30 days.
            </UiAlertDialogDescription>
          </div>
          <UiAlertDialogClose className="icon-btn" aria-label="Close trash confirmation">
            <IconX size={14} />
          </UiAlertDialogClose>
        </div>

        <div className="crud-dialog-body">
          <div className="crud-target-card">
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>{title}</div>
            <div className="mono" style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 2 }}>
              {relPath}
            </div>
          </div>

          {backlinkCount > 0 && (
            <div className="lock-inline-notice is-warn" role="alert">
              <IconAlert size={14} className="lock-notice-icon" />
              <span>
                <strong>
                  {backlinkCount} incoming backlink{backlinkCount === 1 ? '' : 's'}
                </strong>{' '}
                point to this note. Moving it to Trash will leave those links unresolved until
                restored.
              </span>
            </div>
          )}

          <div className="crud-dialog-footer">
            <UiAlertDialogClose className="btn">Cancel</UiAlertDialogClose>
            <UiButton
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() => void onConfirm()}
            >
              {busy ? <IconLoader size={13} /> : <IconTrash size={13} />}
              <span>{busy ? 'Moving to Trash...' : 'Move to Trash'}</span>
            </UiButton>
          </div>
        </div>
      </UiAlertDialogContent>
    </UiAlertDialog>
  );
}
