import {
  type ProjectDocument,
  type ProjectDocuments,
  ProjectFileOperationError,
  type ProjectFiles,
  type ProjectFilesSnapshot,
} from '@riftydev/workbench';

// initialPath may be inside a directory omitted from the source snapshot.
export function isExcludedPath(path: string, snapshot: ProjectFilesSnapshot) {
  return path
    .split('/')
    .slice(1, -1)
    .some((part) => snapshot.excludedDirectoryNames.includes(part));
}

function saveError(cause: unknown) {
  if (!(cause instanceof ProjectFileOperationError)) return String(cause);
  const applied =
    cause.mutationOutcome === 'applied' ? ' The project may already show this edit.' : '';
  return `Save could not be confirmed.${applied} Your draft is still here. Try Save again.`;
}

function warnOnExit(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

export interface UnsavedDocument {
  readonly path: string;
  readonly text: string;
}

export function createEditorSession(
  documents: ProjectDocuments,
  initialPath: string | null,
  refresh: () => void,
) {
  let selection = { path: initialPath };
  let file: ProjectDocument | undefined;
  let text: string | undefined;
  let filePending = false;
  let fileFailure: unknown;
  let dirty = false;
  let saving: Promise<void> | undefined;
  let error: string | undefined;
  let settled = false;
  let mounted = false;
  let closed = false;
  let recover: ((draft: UnsavedDocument) => void) | undefined;

  function notify() {
    if (closed) return;
    if (dirty) window.addEventListener('beforeunload', warnOnExit);
    else window.removeEventListener('beforeunload', warnOnExit);
    refresh();
  }

  function selectPath(path: string | null, discard = false) {
    if (filePending) throw new Error('A file operation is in progress.');
    if (closed || saving || (dirty && !discard))
      throw new Error('Save or discard changes before switching files.');
    if (file) void file.close({ dirty: 'discard' });
    settled = false;
    selection = { path };
    file = undefined;
    dirty = false;
    error = undefined;
    text = undefined;
    notify();
  }

  return {
    onUnsavedDocument(handler: typeof recover) {
      recover = handler;
    },
    mount() {
      if (mounted) throw new Error('Mount only one RiftyEditor per project.');
      settled = false;
      mounted = true;
      notify();
      return () => {
        mounted = false;
        notify();
      };
    },
    get mounted() {
      return mounted;
    },
    get selection() {
      return selection;
    },
    get path() {
      return selection.path;
    },
    viewSettled(target: typeof selection) {
      if (target !== selection) return;
      settled = true;
      notify();
    },
    get version() {
      if (mounted && !settled) return null;
      return file?.snapshot().version ?? null;
    },
    get busy() {
      return dirty || !!saving || filePending;
    },
    get filePending() {
      return filePending;
    },
    get fileFailure() {
      return fileFailure;
    },
    clearFileFailure() {
      if (!fileFailure) return;
      fileFailure = undefined;
      notify();
    },
    // Selection belongs to the project even while the host hides the tree.
    async changeFile(files: ProjectFiles, commit: () => Promise<string | null>) {
      const previous = selection.path;
      selectPath(null);
      filePending = true;
      let next: string | null;
      try {
        next = await commit();
      } catch (cause) {
        if (closed) return;
        fileFailure = cause;
        const snapshot = files.snapshot();
        next =
          previous &&
          (isExcludedPath(previous, snapshot) ||
            snapshot.entries.some((entry) => entry.path === previous && entry.kind === 'file'))
            ? previous
            : null;
      } finally {
        filePending = false;
      }
      if (!closed) selectPath(next);
    },
    get saving() {
      return !!saving;
    },
    get error() {
      return error;
    },
    selectPath(path: string | null) {
      selectPath(path);
    },
    discard() {
      selectPath(selection.path, true);
    },

    async open(target: typeof selection, signal: AbortSignal) {
      if (!target.path || closed || target !== selection || signal.aborted) return;
      if (!file) {
        const opened = await documents.open(target.path);
        if (signal.aborted || closed || target !== selection || file) {
          await opened.close();
          return;
        }
        file = opened;
        notify();
      }
      // Keep the atomic version even when Monaco cannot represent the bytes.
      if (text === undefined) {
        try {
          text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            file.snapshot().bytes,
          );
        } catch {
          throw new Error('Cannot edit this file as UTF-8.');
        }
      }
      return text;
    },

    edit(target: typeof selection, value: string) {
      if (closed || target !== selection || !file) return;
      const changed = !dirty;
      text = value;
      dirty = true;
      try {
        file.replace(value);
      } catch (cause) {
        if (error !== String(cause)) {
          error = String(cause);
          notify();
        }
        return;
      }
      if (changed) notify();
    },

    save() {
      if (closed || saving || !dirty || !file) return;
      const document = file;
      const submitted = text;
      error = undefined;
      saving = document
        .save()
        .then(
          () => {
            dirty = submitted !== text || document.snapshot().dirty;
          },
          (cause: unknown) => {
            error = document.snapshot().conflict
              ? 'Save conflict. The file changed. Copy your edits before discarding.'
              : saveError(cause);
          },
        )
        .finally(() => {
          saving = undefined;
          notify();
        });
      notify();
    },

    async close() {
      closed = true;
      window.removeEventListener('beforeunload', warnOnExit);
      await saving;
      if (!file) return;
      try {
        if (dirty && text !== undefined) {
          if (recover) recover({ path: file.path, text });
          else
            console.error(
              'Unsaved editor closed. Provide RiftyProvider onUnsavedDocument to recover drafts.',
            );
        }
      } finally {
        await file.close({ dirty: 'discard' });
      }
    },
  };
}

export type EditorSession = ReturnType<typeof createEditorSession>;
