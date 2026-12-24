import { basename } from '@riftydev/vfs';
import { createSignal } from 'solid-js';
import {
  type EditorTab,
  closeTab,
  nextActiveAfterClose,
  openFileTab,
} from '../glue/editor-tabs.ts';
import type { FsOpsTarget } from '../glue/fs-ops.ts';
import type { EditorApi, EditorOpenFileOptions } from './editor-host-types.ts';

/** What the loaded editor does with a tab beyond the list: its model, pending write and cursor. */
export interface LoadedTabEditor
  extends Pick<EditorApi, 'openFile' | 'closePathTree' | 'flushPendingWrites'> {
  closeFile(id: string): void;
}
export interface PendingReveal {
  readonly id: string;
  readonly line: number;
  readonly column: number;
}

export const NO_ACTIVE_TAB_ID = '__no_active__';

export function titleForFilePath(root: string, path: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : basename(path);
}

/**
 * A project's open tabs, without Monaco: the strip, the tree and the terminal open, switch and close
 * them while the editor is still loading; the editor then opens a model for each and keeps to the
 * same list. So there is nothing to replay: a later action always wins over an earlier one.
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
  let editor: LoadedTabEditor | undefined;
  let reveal: PendingReveal | undefined;
  let choice = 0;
  const close = (id: string): void => (editor ? editor.closeFile(id) : remove(id));

  return {
    initialFiles,
    awaited,
    tabs,
    setTabs,
    activeId,
    setActiveId,
    remove,
    close,
    select(id: string): void {
      choice += 1;
      setActiveId(id);
    },
    /** `path` must be readable by now, or by the time the editor is there. */
    openFile(path: string, options: EditorOpenFileOptions = {}): void {
      const activate = options.activate !== false;
      if (activate) choice += 1;
      if (editor) {
        editor.openFile(path, options);
        return;
      }
      setTabs((open) => openFileTab(open, path, titleForFilePath(root, path)));
      if (!activate) return;
      setActiveId(path);
      if (options.reveal) reveal = { id: path, ...options.reveal };
    },
    /** For a tab that takes time to open (a diff): asks whether the user has picked another since. */
    chooseLater(): () => boolean {
      choice += 1;
      const mine = choice;
      return () => choice === mine;
    },
    closePathTree(path: string): void {
      if (editor) {
        editor.closePathTree(path);
        return;
      }
      const inside = path === '/' ? '/' : `${path}/`;
      for (const tab of tabs())
        if (tab.path === path || tab.path.startsWith(inside)) remove(tab.id);
    },
    flushPendingWrites: (): Promise<void> => editor?.flushPendingWrites() ?? Promise.resolve(),
    activePath: (): string | undefined => tabs().find((tab) => tab.id === activeId())?.path,
    /** Closes the active tab; false when there is none. */
    closeActive(): boolean {
      const id = activeId();
      if (id === NO_ACTIVE_TAB_ID) return false;
      close(id);
      return true;
    },
    /** From here on the editor acts for the list; returns the jump asked for while it was loading. */
    attachEditor(loaded: LoadedTabEditor): PendingReveal | undefined {
      editor = loaded;
      return reveal;
    },
  };
}
export type EditorTabState = ReturnType<typeof createEditorTabState>;
