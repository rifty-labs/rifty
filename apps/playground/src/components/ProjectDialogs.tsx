/** Project dialogs (ADR-0165 §7). */
import { Show, createEffect, onCleanup } from 'solid-js';
import type { Dialog } from '../glue/page-store.ts';
import { containTab } from './contain-tab.ts';
import { Icon } from './icons.tsx';

export function ProjectDialogs(props: {
  dialog: Dialog;
  sessionOnly?: boolean;
  ownerBlocked: boolean;
  archiveBlocked: boolean;
  onStop?: () => void;
  onExport(): void;
  saveName: string;
  renameName: string;
  targetName: string;
  starterLabel: string;
  switchDest: string;
  onSaveName(v: string): void;
  onRenameName(v: string): void;
  onCancel(): void;
  onConfirmSave(): void;
  onConfirmRename(): void;
  onConfirmReset(): void;
  onConfirmDelete(): void;
  onConfirmResetSandbox(): void;
  onSwitchSaveThen(): void;
  onSwitchDiscardThen(): void;
}) {
  const exportUnavailable = () => props.ownerBlocked || (props.archiveBlocked && !props.onStop);
  return (
    <Show when={props.dialog} keyed>
      {(dialog) => {
        const is = (k: NonNullable<Dialog>['kind']): boolean => dialog.kind === k;
        return (
          // biome-ignore lint/a11y/useKeyWithClickEvents: backdrop close — the veil is not an interactive control; its real actions are the keyboard-accessible inner buttons.
          <div class="rf-dialog__veil" onClick={() => props.onCancel()}>
            <div
              class="rf-dialog"
              ref={(el) => {
                const previous = document.activeElement;
                const launcher = previous?.closest('.rf-launcher');
                queueMicrotask(() =>
                  el.querySelector<HTMLElement>('input, button:not(:disabled)')?.focus(),
                );
                onCleanup(() => {
                  queueMicrotask(() => {
                    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
                    // Saving replaces the scratch row, including the button that opened us.
                    else if (launcher?.isConnected) {
                      const saved = launcher.querySelector<HTMLElement>(
                        '[data-project][data-active=true]',
                      );
                      (saved ?? launcher.querySelector('input'))?.focus();
                    }
                  });
                });
              }}
              aria-labelledby="rf-dialog-title"
              aria-describedby={is('export') ? 'rf-export-detail' : undefined}
              onKeyDown={(e) => containTab(e, e.currentTarget)}
              role="dialog"
              aria-modal="true"
              onClick={(e) => e.stopPropagation()}
            >
              <Show when={is('export')}>
                <div class="rf-dialog__icon" data-tone={props.archiveBlocked ? 'amber' : 'lime'}>
                  <Icon name="file-arrow-down" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Export project
                </h2>
                <p class="rf-dialog__body" id="rf-export-detail" aria-live="polite">
                  <Show
                    when={props.onStop}
                    fallback={
                      <>
                        <strong>{props.targetName}</strong>
                        {props.ownerBlocked
                          ? ' is unavailable for export. Wait for the workspace to be ready.'
                          : props.archiveBlocked
                            ? ' still has a running server. Stop it in Terminal to enable the download.'
                            : ' is ready. Download your files as an editable .rifty.json archive.'}
                      </>
                    }
                  >
                    Stop <strong>{props.targetName}</strong> to download a .rifty.json archive. Your
                    files and terminal stay open.
                  </Show>
                </p>
                <div class="rf-dialog__actions">
                  <button
                    type="button"
                    class="rf-btn rf-btn--ghost"
                    ref={(cancel) =>
                      createEffect(() => {
                        // Another server can keep Download disabled after Stop.
                        if (exportUnavailable()) cancel.focus();
                      })
                    }
                    onClick={() => props.onCancel()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class={props.onStop ? 'rf-btn rf-btn--amber' : 'rf-btn rf-btn--lime'}
                    disabled={exportUnavailable()}
                    onClick={() => (props.onStop ? props.onStop() : props.onExport())}
                  >
                    {props.onStop ? 'Stop project' : 'Download archive'}
                  </button>
                </div>
              </Show>
              <Show when={is('save')}>
                <div class="rf-dialog__icon" data-tone="lime">
                  <Icon name="folder-plus" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Save as project
                </h2>
                <p class="rf-dialog__body">
                  {props.sessionOnly
                    ? 'This project lasts only for this session. Export a copy before closing the tab.'
                    : 'Your project autosaves in this browser.'}
                </p>
                <label class="rf-dialog__label" for="rf-project-name">
                  Project name
                </label>
                <input
                  id="rf-project-name"
                  class="rf-dialog__input"
                  aria-label="Project name"
                  value={props.saveName}
                  onInput={(e) => props.onSaveName(e.currentTarget.value)}
                />
                <div class="rf-dialog__actions">
                  <button
                    type="button"
                    class="rf-btn rf-btn--ghost"
                    onClick={() => props.onCancel()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="rf-btn rf-btn--lime"
                    disabled={props.ownerBlocked}
                    onClick={() => props.onConfirmSave()}
                  >
                    Save project
                  </button>
                </div>
              </Show>
              <Show when={is('rename')}>
                <div class="rf-dialog__icon">
                  <Icon name="pencil-to-square" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Rename project
                </h2>
                <input
                  class="rf-dialog__input"
                  aria-label="Project name"
                  value={props.renameName}
                  onInput={(e) => props.onRenameName(e.currentTarget.value)}
                />
                <div class="rf-dialog__actions">
                  <button
                    type="button"
                    class="rf-btn rf-btn--ghost"
                    onClick={() => props.onCancel()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="rf-btn rf-btn--lime"
                    disabled={props.ownerBlocked}
                    onClick={() => props.onConfirmRename()}
                  >
                    Rename
                  </button>
                </div>
              </Show>
              <Show when={is('reset')}>
                <div class="rf-dialog__icon" data-tone="amber">
                  <Icon name="arrow-rotate-left" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Reset to starter
                </h2>
                <p class="rf-dialog__body">
                  This discards every edit in <strong>{props.targetName}</strong> and restores the
                  clean {props.starterLabel} starter files. This can't be undone.
                </p>
                <div class="rf-dialog__actions">
                  <button
                    type="button"
                    class="rf-btn rf-btn--ghost"
                    onClick={() => props.onCancel()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="rf-btn rf-btn--amber"
                    disabled={props.ownerBlocked}
                    onClick={() => props.onConfirmReset()}
                  >
                    Reset files
                  </button>
                </div>
              </Show>
              <Show when={is('delete')}>
                <div class="rf-dialog__icon" data-tone="danger">
                  <Icon name="trash-bin" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Delete project
                </h2>
                <p class="rf-dialog__body">
                  Delete <strong>{props.targetName}</strong> and its files. You can undo this right
                  after.
                </p>
                <div class="rf-dialog__actions">
                  <button
                    type="button"
                    class="rf-btn rf-btn--ghost"
                    onClick={() => props.onCancel()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="rf-btn rf-btn--danger"
                    onClick={() => props.onConfirmDelete()}
                  >
                    Delete
                  </button>
                </div>
              </Show>
              <Show when={is('switch')}>
                <div class="rf-dialog__icon" data-tone="amber">
                  <Icon name="triangle-exclamation-fill" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Discard unsaved scratch?
                </h2>
                <p class="rf-dialog__body">
                  Opening <strong>{props.switchDest}</strong> restarts the dev server and discards
                  your unsaved draft. Save it first to keep it.
                </p>
                <div class="rf-dialog__actions rf-dialog__actions--stack">
                  <button
                    type="button"
                    class="rf-btn rf-btn--lime rf-btn--block"
                    onClick={() => props.onSwitchSaveThen()}
                  >
                    Save scratch, then continue
                  </button>
                  <div class="rf-dialog__actions">
                    <button
                      type="button"
                      class="rf-btn rf-btn--ghost"
                      onClick={() => props.onCancel()}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      class="rf-btn rf-btn--danger-outline"
                      disabled={props.ownerBlocked}
                      onClick={() => props.onSwitchDiscardThen()}
                    >
                      Discard & continue
                    </button>
                  </div>
                </div>
              </Show>
              <Show when={is('reset-sandbox')}>
                <div class="rf-dialog__icon" data-tone="danger">
                  <Icon name="trash-bin" size={20} />
                </div>
                <h2 class="rf-dialog__title" id="rf-dialog-title">
                  Reset browser sandbox?
                </h2>
                <p class="rf-dialog__body">
                  This deletes <strong>every saved project, scratch, and installed package</strong>{' '}
                  from this browser (OPFS, storage, caches, service worker) and reloads. This can't
                  be undone.
                </p>
                <div class="rf-dialog__actions">
                  <button
                    type="button"
                    class="rf-btn rf-btn--ghost"
                    onClick={() => props.onCancel()}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    class="rf-btn rf-btn--danger"
                    data-action="confirm-reset-browser-sandbox"
                    onClick={() => props.onConfirmResetSandbox()}
                  >
                    Reset sandbox
                  </button>
                </div>
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
