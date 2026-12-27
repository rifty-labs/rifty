/// <reference path="./monaco.d.ts" />
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import type { EditorSession } from './editor-session.ts';
import { useProject } from './provider.tsx';
import { themeRef } from './theme.ts';

const theme = { border: 'var(--rifty-editor-border, revert-layer)' };

export interface RiftyEditorProps {
  className?: string;
  style?: CSSProperties;
}

export function RiftyEditor(props: RiftyEditorProps) {
  const project = useProject();
  return project ? <EditorView {...props} editor={project.editor} /> : null;
}

function EditorView({ editor, className, style }: RiftyEditorProps & { editor: EditorSession }) {
  const { selection, busy, saving, path } = editor;
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<{ selection: typeof selection; error?: string }>();
  useEffect(() => editor.mount(), [editor]);
  useEffect(() => {
    if (!selection.path || !host.current) return;
    const container = host.current;
    const abort = new AbortController();
    let dispose: (() => void) | undefined;
    async function start() {
      const [monaco, text] = await Promise.all([
        import('#monaco'),
        editor.open(selection, abort.signal),
      ]);
      if (abort.signal.aborted || text === undefined || selection !== editor.selection) return;
      const shadow = container.shadowRoot ?? container.attachShadow({ mode: 'open' });
      const stylesheet = document.createElement('style');
      stylesheet.textContent = monaco.styles;
      const node = document.createElement('div');
      node.style.height = '100%';
      const ariaContainerElement = document.createElement('div');
      shadow.replaceChildren(stylesheet, node, ariaContainerElement);
      const instance = monaco.editor.create(node, {
        value: text,
        ariaContainerElement,
        ariaLabel: selection.path ?? 'Editor',
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
      });
      dispose = () => {
        instance.dispose();
        shadow.replaceChildren();
      };
      const value = () => instance.getModel()!.getValue(undefined, true);
      if (value() !== text) {
        dispose();
        dispose = undefined;
        throw new Error('Monaco cannot preserve these line endings.');
      }
      instance.onDidChangeModelContent(() => editor.edit(selection, value()));
      editor.viewSettled(selection);
      setView({ selection });
    }
    void start().catch((cause: unknown) => {
      if (abort.signal.aborted) return;
      editor.viewSettled(selection);
      setView({ selection, error: String(cause) });
    });
    return () => {
      abort.abort();
      dispose?.();
    };
  }, [editor, selection]);

  const current = view?.selection === selection ? view : undefined;
  const error = current?.error ?? editor.error;
  return (
    <section aria-label="Editor" className={className} style={style} ref={themeRef(theme, style)}>
      <span>{path ?? 'Select a file'}</span>
      {path && (
        <>
          <output>
            {saving
              ? 'Saving…'
              : busy
                ? 'Unsaved changes'
                : !current
                  ? 'Opening…'
                  : error
                    ? 'Unavailable'
                    : 'Saved'}
          </output>
          <button type="button" disabled={!busy || saving} onClick={editor.save}>
            Save
          </button>
          {busy && (
            <button type="button" disabled={saving} onClick={editor.discard}>
              Discard changes
            </button>
          )}
          {error && <p role="alert">{error}</p>}
          <div ref={host} style={{ height: 'var(--rifty-editor-height, 20rem)' }} />
        </>
      )}
    </section>
  );
}
