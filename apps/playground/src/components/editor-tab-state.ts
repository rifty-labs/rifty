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

/** What the loaded editor does with a tab beyond the list: its model and pending write. */
export interface LoadedTabEditor
  extends Pick<EditorApi, 'openFile' | 'closePathTree' | 'flushPendingWrites'> {
  closeFile(id: string): void;
}
export const NO_ACTIVE_TAB_ID = '__no_active__';

export function titleForFilePath(root: string, path: string): string {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : basename(path);
}

function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root === '/' ? '/' : `${root}/`);
}

/**
 * A project's open tabs, without Monaco: the strip, the tree and the terminal open, switch and close
 * them while the editor is still loading; the editor then opens a model for each and keeps to the
 * same list. What cannot open at once waits as the one `later`, until the user does anything else.
 */
export function createEditorTabState(
  initialFiles: readonly string[] = [],
  root = '/',
  vfs?: Pick<FsOpsTarget, 'readFileBytesSync'>,
) {
  /** Initial files with no bytes yet: no tab before there is something to show. */
  const awaited = new Set<string>();
  let initial: EditorTab[] = [];
  for (const path of initialFiles) {
    try {
      vfs?.readFileBytesSync(path);
      initial = openFileTab(initial, path, titleForFilePath(root, path));
    } catch {
      awaited.add(path);
    }
  }
  const [tabs, setTabs] = createSignal(initial);
  const [activeId, setActiveId] = createSignal(initial[0]?.id ?? NO_ACTIVE_TAB_ID);

  /** What the user asked for last, if it waits and nothing was done since. */
  let waiting: { readonly mutation: boolean } | undefined;
  let released = false;
  let editor: LoadedTabEditor | undefined;

  function remove(id: string): void {
    const before = tabs();
    const next = nextActiveAfterClose(before, id, activeId());
    const after = closeTab(before, id);
    setTabs(after);
    setActiveId(
      next && after.some((tab) => tab.id === next) ? next : (after[0]?.id ?? NO_ACTIVE_TAB_ID),
    );
  }

  /**
   * For what cannot open at once: a file being read, a diff that needs Monaco. Asked when it is ready.
   * Before the editor is loaded, anything the user does to the tabs or files afterwards cancels it.
   * Asked for in the loaded editor, it is always carried out.
   */
  function later(mutation = false): () => boolean {
    if (editor) return () => !released;
    const mine = { mutation };
    waiting = mine;
    return () => !released && waiting === mine;
  }

  function close(id: string): void {
    waiting = undefined;
    if (editor) editor.closeFile(id);
    else remove(id);
  }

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
      waiting = undefined;
      setActiveId(id);
    },
    later: () => later(),
    /** `later` for the file that a rename or a create makes; its own closing of the old tab is no
     * reason to cancel. */
    afterMutation(open: (path: string) => void): (path: string) => void {
      const wanted = later(true);
      return (path) => {
        if (wanted()) open(path);
      };
    },
    /** The project is closed: nothing asked for in it opens any more. */
    release(): void {
      released = true;
    },
    /** `path` must be readable by now, or by the time the editor is there. */
    openFile(path: string, options?: EditorOpenFileOptions): void {
      awaited.delete(path);
      if (editor) {
        editor.openFile(path, options);
        return;
      }
      // No line to go to here: only Problems has one, and the loaded editor fills it.
      setTabs((open) => openFileTab(open, path, titleForFilePath(root, path)));
      setActiveId(path);
    },
    /** For the app's own changes to the files. */
    closePathTree(path: string): void {
      if (!waiting?.mutation) waiting = undefined;
      if (editor) {
        editor.closePathTree(path);
        return;
      }
      for (const tab of tabs()) if (isInside(tab.path, path)) remove(tab.id);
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
    /** From here on the editor acts for the list. */
    attachEditor(loaded: LoadedTabEditor): void {
      editor = loaded;
    },
  };
}
export type EditorTabState = ReturnType<typeof createEditorTabState>;
