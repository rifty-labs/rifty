import { basename } from '@riftydev/vfs';
import { createSignal } from 'solid-js';
import {
  type EditorTab,
  closeTab,
  nextActiveAfterClose,
  openFileTab,
} from '../glue/editor-tabs.ts';
import type { FsOpsTarget } from '../glue/fs-ops.ts';

export const NO_ACTIVE_TAB_ID = '__no_active__';

export function titleForFilePath(root: string, path: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : basename(path);
}

/**
 * A project's open tabs, without Monaco: the strip paints, switches and closes them while the editor
 * is still loading; the editor then opens a model for each and keeps to the same list.
 */
export function createEditorTabState(
  initialFiles: readonly string[] = [],
  root = '/',
  vfs?: Pick<FsOpsTarget, 'readFileBytesSync'>,
) {
  /** Initial files with no bytes yet: no tab before there is something to show. */
  const awaited: string[] = [];
  let initial: EditorTab[] = [];
  for (const path of initialFiles) {
    try {
      vfs?.readFileBytesSync(path);
      initial = openFileTab(initial, path, titleForFilePath(root, path));
    } catch {
      awaited.push(path);
    }
  }
  const [tabs, setTabs] = createSignal(initial);
  const [activeId, setActiveId] = createSignal(initial[0]?.id ?? NO_ACTIVE_TAB_ID);

  function remove(id: string): void {
    const before = tabs();
    const next = nextActiveAfterClose(before, id, activeId());
    const after = closeTab(before, id);
    setTabs(after);
    setActiveId(
      next && after.some((tab) => tab.id === next) ? next : (after[0]?.id ?? NO_ACTIVE_TAB_ID),
    );
  }
  let closeInEditor: ((id: string) => void) | undefined;
  const close = (id: string): void => (closeInEditor ?? remove)(id);

  return {
    initialFiles,
    awaited,
    tabs,
    setTabs,
    activeId,
    setActiveId,
    remove,
    close,
    /** Closes the active tab; false when there is none. */
    closeActive(): boolean {
      const id = activeId();
      if (id === NO_ACTIVE_TAB_ID) return false;
      close(id);
      return true;
    },
    /** The loaded editor closes a tab together with its model and pending write. */
    attachEditor(closeFile: (id: string) => void): void {
      closeInEditor = closeFile;
    },
  };
}
export type EditorTabState = ReturnType<typeof createEditorTabState>;
