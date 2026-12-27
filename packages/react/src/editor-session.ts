import {
  type ProjectDocument,
  type ProjectDocuments,
  ProjectFileOperationError,
} from '@riftydev/workbench';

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
  let text = '';
  let dirty = false;
  let saving: Promise<void> | undefined;
  let error: string | undefined;
  let ready = false;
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
    if (closed || saving || (dirty && !discard))
      throw new Error('Save or discard changes before switching files.');
    if (file) void file.close({ dirty: 'discard' });
    ready = false;
    selection = { path };
    file = undefined;
    dirty = false;
    error = undefined;
    text = '';
    notify();
  }

  return {
    onUnsavedDocument(handler: typeof recover) {
      recover = handler;
    },
    mount() {
      if (mounted) throw new Error('Mount only one RiftyEditor per project.');
      ready = false;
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
    ready(target: typeof selection) {
      if (target !== selection) return;
      ready = true;
      notify();
    },
    get version() {
      if (mounted && !ready) return null;
      return file?.snapshot().version ?? null;
    },
    get busy() {
      return dirty || !!saving;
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
        try {
          text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
            opened.snapshot().bytes,
          );
        } catch {
          await opened.close();
          throw new Error('Cannot edit this file as UTF-8.');
        }
        file = opened;
        notify();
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
      saving = document
        .save()
        .then(
          () => {
            dirty = submitted !== text || document.snapshot().dirty;
            if (!dirty) error = undefined;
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
        if (dirty) {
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
