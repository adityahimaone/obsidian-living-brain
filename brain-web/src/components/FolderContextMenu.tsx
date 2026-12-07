import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBrain } from '@/context/BrainContext';
import { brainApi } from '@/lib/api';
import { useRouter } from '@/lib/router';
import type { FolderNode, FolderRenameResponse, FolderTrashResponse } from '@/types/brain';
import { CreateNoteDialog } from './NoteActionModals';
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
} from '@/components/ui';
import {
  IconAlert,
  IconFolder,
  IconFolderOpen,
  IconLoader,
  IconPlus,
  IconRename,
  IconShield,
  IconTrash,
  IconX,
} from './Icons';

export interface FolderContextTarget {
  name: string;
  path: string;
  fileCount: number;
  x: number;
  y: number;
}

export function getFolderMenuAnchor(e: React.MouseEvent<HTMLElement>): { x: number; y: number } {
  const rect = e.currentTarget.getBoundingClientRect();
  const hasPointer = e.clientX > 0 || e.clientY > 0;
  return {
    x: hasPointer ? e.clientX : Math.round(rect.left + Math.min(rect.width * 0.65, 180)),
    y: hasPointer ? e.clientY : Math.round(rect.bottom + 4),
  };
}

export function makeFolderTarget(
  folder: Pick<FolderNode, 'name' | 'path' | 'file_count'>,
  e: React.MouseEvent<HTMLElement>,
): FolderContextTarget {
  const { x, y } = getFolderMenuAnchor(e);
  return {
    name: folder.name,
    path: folder.path,
    fileCount: folder.file_count,
    x,
    y,
  };
}

interface MenuCoords {
  left: number;
  top: number;
  origin: string;
}

const VIEWPORT_PAD = 10;
const EST_MENU_W = 248;
const EST_MENU_H = 224;

function computeClampedCoords(
  anchorX: number,
  anchorY: number,
  menuW: number,
  menuH: number,
): MenuCoords {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const flipX = anchorX + menuW + VIEWPORT_PAD > vw && anchorX - menuW >= VIEWPORT_PAD;
  const flipY = anchorY + menuH + VIEWPORT_PAD > vh && anchorY - menuH >= VIEWPORT_PAD;

  let left = flipX ? anchorX - menuW : anchorX;
  let top = flipY ? anchorY - menuH : anchorY;

  left = Math.max(VIEWPORT_PAD, Math.min(left, Math.max(VIEWPORT_PAD, vw - menuW - VIEWPORT_PAD)));
  top = Math.max(VIEWPORT_PAD, Math.min(top, Math.max(VIEWPORT_PAD, vh - menuH - VIEWPORT_PAD)));

  const originY = flipY ? 'bottom' : 'top';
  const originX = flipX ? 'right' : 'left';
  return { left, top, origin: `${originY} ${originX}` };
}

export function FolderContextMenu({
  target,
  onClose,
  onOpenFolder,
  onFolderRenamed,
  onFolderTrashed,
}: {
  target: FolderContextTarget | null;
  onClose: () => void;
  onOpenFolder: (folderPath: string) => void;
  onFolderRenamed?: (oldPath: string, newPath: string, res: FolderRenameResponse) => void;
  onFolderTrashed?: (folderPath: string, res?: FolderTrashResponse) => void;
}) {
  const {
    auth,
    refreshTree,
    refreshFolders,
    refreshTrashCount,
    setTrashCount,
    optimisticRemove,
    bumpDataVersion,
    pushToast,
    dismissToast,
  } = useBrain();
  const { navigate } = useRouter();

  const menuRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<MenuCoords>(() =>
    computeClampedCoords(target?.x ?? 16, target?.y ?? 16, EST_MENU_W, EST_MENU_H),
  );

  // Active dialogs triggered from the menu (survive menu close!)
  const [createInFolder, setCreateInFolder] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<FolderContextTarget | null>(null);
  const [trashTarget, setTrashTarget] = useState<FolderContextTarget | null>(null);

  // Rename dialog state
  const [renameInput, setRenameInput] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  // Trash dialog state
  const [trashError, setTrashError] = useState<string | null>(null);

  // Recalculate viewport-clamped position when target changes or menu mounts
  useLayoutEffect(() => {
    if (!target) return;
    const el = menuRef.current;
    const width = el?.offsetWidth || EST_MENU_W;
    const height = el?.offsetHeight || EST_MENU_H;
    setCoords(computeClampedCoords(target.x, target.y, width, height));
  }, [target]);

  // Focus first item & handle Escape / click-outside / scroll / resize
  useEffect(() => {
    if (!target) return;

    const raf = window.requestAnimationFrame(() => {
      const firstBtn = menuRef.current?.querySelector<HTMLButtonElement>(
        'button[role="menuitem"]:not(:disabled)',
      );
      firstBtn?.focus({ preventScroll: true });
    });

    const handlePointerDown = (e: PointerEvent) => {
      const node = e.target as Node | null;
      if (menuRef.current && node && !menuRef.current.contains(node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    const handleDismissOnScroll = (e: Event) => {
      const node = e.target as Node | null;
      if (menuRef.current && node && menuRef.current.contains(node)) return;
      onClose();
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('scroll', handleDismissOnScroll, true);

    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('scroll', handleDismissOnScroll, true);
    };
  }, [target, onClose]);

  // Sync rename input when rename dialog opens
  useEffect(() => {
    if (renameTarget) {
      setRenameInput(renameTarget.path);
      setRenameError(null);
    }
  }, [renameTarget]);

  // Reset trash error when trash dialog opens
  useEffect(() => {
    if (trashTarget) {
      setTrashError(null);
    }
  }, [trashTarget]);

  const handleMenuKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const items = Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[role="menuitem"]:not(:disabled)',
        ) ?? [],
      );
      if (items.length === 0) return;

      const currentIndex = items.findIndex((el) => el === document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = items[(currentIndex + 1) % items.length];
        next?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = items[(currentIndex - 1 + items.length) % items.length];
        prev?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1]?.focus();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        onClose();
      }
    },
    [onClose],
  );

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget || renameBusy) return;
    const cleaned = renameInput.trim().replace(/^\/+|\/+$/g, '');
    if (!cleaned || cleaned === renameTarget.path) return;
    setRenameBusy(true);
    setRenameError(null);
    try {
      const res = await brainApi.renameFolder(renameTarget.path, cleaned);
      const oldPath = renameTarget.path;
      const oldName = renameTarget.name;
      const newName = res.new_path.split('/').pop() || res.new_path;
      setRenameTarget(null);
      bumpDataVersion();
      await Promise.allSettled([refreshTree(), refreshFolders(), refreshTrashCount()]);
      onFolderRenamed?.(oldPath, res.new_path, res);
      pushToast({
        kind: 'success',
        title: `Renamed folder "${oldName}" → "${newName}"`,
        detail: `${res.moved_files} ${res.moved_files === 1 ? 'file' : 'files'} moved${
          res.rewritten_links_count > 0
            ? ` · ${res.rewritten_links_count} wikilink${res.rewritten_links_count === 1 ? '' : 's'} updated`
            : ''
        }`,
      });
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'Unable to rename folder');
    } finally {
      setRenameBusy(false);
    }
  };

  const handleConfirmTrash = () => {
    if (!trashTarget) return;
    const { path: folderPath, name: folderName, fileCount } = trashTarget;
    const fileLabel = `${fileCount} ${fileCount === 1 ? 'file' : 'files'}`;

    // 0 ms optimistic pipeline: dismiss dialog, prune BrainContext & UI immediately
    setTrashTarget(null);
    setTrashError(null);
    const rollback = optimisticRemove({ folderPath });
    onFolderTrashed?.(folderPath);

    const trashPromise = brainApi.trashFolder(folderPath);

    const toastId = pushToast({
      kind: 'info',
      title: `Moved folder "${folderName}" (${fileLabel}) to Trash`,
      detail: 'Recoverable for 30 days in Trash Bin.',
      action: {
        label: 'Undo',
        onClick: async () => {
          try {
            const res = await trashPromise;
            const ids = res.trashed_items.map((item) => item.id).filter(Boolean);
            if (ids.length === 0) {
              navigate('/studio/hygiene?tab=trash');
              return;
            }
            if (ids.length === 1) {
              const restored = await brainApi.restoreTrashedItem(ids[0]);
              if (typeof restored.trash_count === 'number') {
                setTrashCount(restored.trash_count);
              }
            } else {
              const restored = await brainApi.bulkRestoreTrash(ids);
              if (typeof restored.trash_count === 'number') {
                setTrashCount(restored.trash_count);
              }
            }
            bumpDataVersion();
            void refreshTrashCount();
            pushToast({
              kind: 'success',
              title: `Restored folder "${folderName}"`,
              detail: `${ids.length} ${ids.length === 1 ? 'file' : 'files'} restored to active vault.`,
            });
          } catch (err) {
            pushToast({
              kind: 'error',
              title: 'Undo failed',
              detail: err instanceof Error ? err.message : 'Unable to restore trashed folder',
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
        onFolderTrashed?.(folderPath, res);
      })
      .catch((err) => {
        rollback();
        dismissToast(toastId);
        pushToast({
          kind: 'error',
          title: `Failed to trash "${folderName}"`,
          detail: err instanceof Error ? err.message : 'Server rejected folder trash — restored view.',
        });
      });
  };

  const fileCountLabel = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

  return (
    <>
      {target &&
        createPortal(
          <div
            ref={menuRef}
            className="folder-ctx-menu"
            role="menu"
            aria-label={`Folder actions for ${target.name}`}
            data-folder-context-menu="open"
            data-folder-path={target.path}
            style={{
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              transformOrigin: coords.origin,
            }}
            onKeyDown={handleMenuKeyDown}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="folder-ctx-head">
              <IconFolder size={12} className="folder-ctx-head-icon" />
              <span className="folder-ctx-path mono" title={target.path}>
                {target.path}
              </span>
              <span className="folder-ctx-badge mono tabular">{target.fileCount}</span>
            </div>

            <div className="folder-ctx-list">
              <button
                type="button"
                role="menuitem"
                className="folder-ctx-item"
                data-folder-action="open"
                onClick={() => {
                  const path = target.path;
                  onClose();
                  onOpenFolder(path);
                }}
              >
                <IconFolderOpen size={14} />
                <span>Open Folder</span>
              </button>

              {auth.is_owner && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="folder-ctx-item"
                    data-folder-action="new-note"
                    onClick={() => {
                      const path = target.path;
                      onClose();
                      setCreateInFolder(path);
                    }}
                  >
                    <IconPlus size={14} />
                    <span>New Note in Folder</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    className="folder-ctx-item"
                    data-folder-action="rename"
                    onClick={() => {
                      const current = target;
                      onClose();
                      setRenameTarget(current);
                    }}
                  >
                    <IconRename size={14} />
                    <span>Rename Folder</span>
                  </button>

                  <div className="folder-ctx-divider" role="separator" />

                  <button
                    type="button"
                    role="menuitem"
                    className="folder-ctx-item is-danger"
                    data-folder-action="trash"
                    onClick={() => {
                      const current = target;
                      onClose();
                      setTrashTarget(current);
                    }}
                  >
                    <IconTrash size={14} />
                    <span>Move Folder to Trash ({fileCountLabel(target.fileCount)})</span>
                  </button>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}

      {auth.is_owner && (
        <>
          <CreateNoteDialog
            open={createInFolder !== null}
            onOpenChange={(open) => {
              if (!open) setCreateInFolder(null);
            }}
            defaultFolder={createInFolder ?? '00-Inbox'}
          />

          <UiDialog
            open={Boolean(renameTarget)}
            onOpenChange={(open) => {
              if (!open && !renameBusy) setRenameTarget(null);
            }}
          >
            <UiDialogBackdrop />
            <UiDialogContent className="crud-dialog">
              <div className="panel-head">
                <div>
                  <UiDialogTitle className="panel-title crud-dialog-title">
                    <IconRename size={14} />
                    <span>Rename Folder</span>
                  </UiDialogTitle>
                  <UiDialogDescription className="crud-dialog-desc">
                    Renames or relocates this folder and updates nested files &amp; path-qualified
                    wikilinks atomically.
                  </UiDialogDescription>
                </div>
                <UiDialogClose className="icon-btn" aria-label="Close rename folder dialog">
                  <IconX size={14} />
                </UiDialogClose>
              </div>

              {renameTarget && (
                <form onSubmit={handleRenameSubmit} className="crud-dialog-body">
                  <UiField name="rename-folder-path">
                    <UiFieldLabel>New Folder Path</UiFieldLabel>
                    <UiInput
                      value={renameInput}
                      onValueChange={(v) => {
                        setRenameInput(v);
                        if (renameError) setRenameError(null);
                      }}
                      className="mono"
                      placeholder="Projects/Renamed-Folder"
                      autoFocus
                      disabled={renameBusy}
                    />
                    <UiFieldDescription>
                      Current: <code className="mono">{renameTarget.path}</code> (
                      {fileCountLabel(renameTarget.fileCount)})
                    </UiFieldDescription>
                  </UiField>

                  {renameError && (
                    <div className="lock-inline-notice is-error" role="alert">
                      <IconAlert size={14} className="lock-notice-icon" />
                      <span>{renameError}</span>
                    </div>
                  )}

                  <div className="crud-dialog-footer">
                    <UiDialogClose className="btn" disabled={renameBusy}>
                      Cancel
                    </UiDialogClose>
                    <UiButton
                      type="submit"
                      variant="primary"
                      disabled={
                        renameBusy ||
                        !renameInput.trim() ||
                        renameInput.trim().replace(/^\/+|\/+$/g, '') === renameTarget.path
                      }
                    >
                      {renameBusy ? <IconLoader size={13} /> : <IconRename size={13} />}
                      <span>{renameBusy ? 'Renaming...' : 'Rename Folder'}</span>
                    </UiButton>
                  </div>
                </form>
              )}
            </UiDialogContent>
          </UiDialog>

          <UiAlertDialog
            open={Boolean(trashTarget)}
            onOpenChange={(open) => {
              if (!open) setTrashTarget(null);
            }}
          >
            <UiAlertDialogBackdrop />
            <UiAlertDialogContent className="crud-dialog crud-dialog-compact">
              <div className="panel-head">
                <div>
                  <UiAlertDialogTitle className="panel-title crud-dialog-title">
                    <IconTrash size={14} />
                    <span>Move Folder to Trash</span>
                  </UiAlertDialogTitle>
                  <UiAlertDialogDescription className="crud-dialog-desc">
                    Soft-deletes all files in this folder into{' '}
                    <code className="mono">_system/_trash/</code> and syncs removal across devices.
                  </UiAlertDialogDescription>
                </div>
                <UiAlertDialogClose className="icon-btn" aria-label="Close trash folder confirmation">
                  <IconX size={14} />
                </UiAlertDialogClose>
              </div>

              {trashTarget && (
                <div className="crud-dialog-body">
                  <div className="crud-target-card">
                    <div className="folder-trash-card-top">
                      <IconFolder size={14} />
                      <span style={{ fontWeight: 600, fontSize: 13.5 }}>{trashTarget.name}</span>
                      <span className="pill mono tabular" style={{ marginLeft: 'auto' }}>
                        {fileCountLabel(trashTarget.fileCount)}
                      </span>
                    </div>
                    <div
                      className="mono"
                      style={{ fontSize: 11.5, color: 'var(--ink-3)', marginTop: 4 }}
                    >
                      {trashTarget.path}
                    </div>
                  </div>

                  <div className="lock-inline-notice is-info" role="status">
                    <IconShield size={14} className="lock-notice-icon" />
                    <span>
                      <strong>Recoverable for 30 days in Trash Bin.</strong> Instant Undo appears as
                      soon as you confirm.
                    </span>
                  </div>

                  {trashError && (
                    <div className="lock-inline-notice is-error" role="alert">
                      <IconAlert size={14} className="lock-notice-icon" />
                      <span>{trashError}</span>
                    </div>
                  )}

                  <div className="crud-dialog-footer">
                    <UiAlertDialogClose className="btn">
                      Cancel
                    </UiAlertDialogClose>
                    <UiButton
                      type="button"
                      variant="danger"
                      data-confirm-folder-trash="true"
                      onClick={handleConfirmTrash}
                    >
                      <IconTrash size={13} />
                      <span>{`Move to Trash (${fileCountLabel(trashTarget.fileCount)})`}</span>
                    </UiButton>
                  </div>
                </div>
              )}
            </UiAlertDialogContent>
          </UiAlertDialog>
        </>
      )}
    </>
  );
}
