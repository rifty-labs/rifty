import { basename } from '@riftydev/vfs';
import { createSignal } from 'solid-js';
import {
  type EditorTab,
  closeTab,
  nextActiveAfterClose,
  openFileTab,
} from '../glue/editor-tabs.ts';
import type { FsOpsTarget } from '../glue/fs-ops.ts';
import type { EditorApi, EditorOpenFileOptions, EditorOpenOutcome } from './editor-host-types.ts';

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

function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(root === '/' ? '/' : `${root}/`);
}

/**
 * A project's open tabs, without Monaco: the strip, the tree and the terminal open, switch and close
 * them while the editor is still loading; the editor then opens a model for each and keeps to the
 * same list. What cannot open at once (`request`) asks, when it can, what has been done since.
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

  /** Counts what the user does to the tabs: a pick, a request, a close. */
  let clock = 0;
  let picked = 0;
  /** Paths (with what is under them) and tab ids that were closed, and when. */
  const closed: { readonly root: string; readonly at: number }[] = [];
  let released = false;
  let editor: LoadedTabEditor | undefined;
  let reveal: PendingReveal | undefined;

  function remove(id: string): void {
    if (reveal?.id === id) reveal = undefined;
    const before = tabs();
    const next = nextActiveAfterClose(before, id, activeId());
    const after = closeTab(before, id);
    setTabs(after);
    setActiveId(
      next && after.some((tab) => tab.id === next) ? next : (after[0]?.id ?? NO_ACTIVE_TAB_ID),
    );
  }
  function close(id: string): void {
    clock += 1;
    closed.push({ root: id, at: clock });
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
      clock += 1;
      picked = clock;
      setActiveId(id);
    },
    /** The user asked for tab `id`, which takes time to open; ask the result once it can. */
    request(id: string): () => EditorOpenOutcome {
      clock += 1;
      const at = clock;
      picked = at;
      return () => {
        if (released || closed.some((it) => it.at >= at && isInside(id, it.root))) return 'drop';
        return picked === at || activeId() === NO_ACTIVE_TAB_ID ? 'show' : 'behind';
      };
    },
    /** For a file that a rename or a create is about to make: opens it unless the user has done
     * anything to the tabs since, as a rename keeps the tab of the active file only. */
    later(open: (path: string) => void): (path: string) => void {
      const at = clock;
      return (path) => {
        if (!released && clock === at) open(path);
      };
    },
    /** The project is closed: nothing asked for in it opens any more. */
    release(): void {
      released = true;
    },
    /** `path` must be readable by now, or by the time the editor is there. */
    openFile(
      path: string,
      options: Pick<EditorOpenFileOptions, 'reveal'> = {},
      outcome: EditorOpenOutcome = 'show',
    ): void {
      if (outcome === 'drop') return;
      awaited.delete(path);
      if (editor) {
        editor.openFile(path, { ...options, activate: outcome === 'show' });
        return;
      }
      setTabs((open) => openFileTab(open, path, titleForFilePath(root, path)));
      if (outcome === 'behind') return;
      setActiveId(path);
      if (options.reveal) reveal = { id: path, ...options.reveal };
    },
    /** For the app's own changes to the files. */
    closePathTree(path: string): void {
      closed.push({ root: path, at: clock });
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
    /** From here on the editor acts for the list; returns the jump asked for while it was loading. */
    attachEditor(loaded: LoadedTabEditor): PendingReveal | undefined {
      editor = loaded;
      return reveal;
    },
  };
}
export type EditorTabState = ReturnType<typeof createEditorTabState>;
