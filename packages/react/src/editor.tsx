/// <reference path="./monaco.d.ts" />
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { EditorSession } from './editor-session.ts';
import { useProject } from './provider.tsx';
import { themeRef } from './theme.ts';

const exitHint = 'Press Escape, then Tab or Shift+Tab to leave the editor.';
const theme = { border: 'var(--rifty-editor-border, revert-layer)' };

export interface RiftyEditorProps {
  theme?: 'light' | 'dark';
  className?: string;
  style?: CSSProperties;
}

export function RiftyEditor(props: RiftyEditorProps) {
  const project = useProject();
  return project ? <EditorView {...props} editor={project.editor} /> : null;
}

function EditorView({
  editor,
  className,
  style,
  theme: mode,
}: RiftyEditorProps & { editor: EditorSession }) {
  const { selection, busy, saving, path } = editor;
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<{
    selection: typeof selection;
    instance?: ReturnType<typeof import('#monaco').create>;
    error?: string;
  }>();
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
      node.style.cssText =
        'all:initial; display:block; height:100%; direction:ltr; text-align:left; visibility:inherit; pointer-events:inherit';
      const ariaContainerElement = document.createElement('div');
      shadow.replaceChildren(stylesheet, monaco.layoutRoot, ariaContainerElement);
      monaco.layoutRoot.append(node);
      let escape = false;
      node.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Shift') return;
          const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing;
          // Leave this Tab to the browser before Monaco consumes it as indentation.
          if (escape && plain && event.key === 'Tab') event.stopPropagation();
          escape = plain && event.key === 'Escape';
        },
        true,
      );
      node.addEventListener('focusout', () => {
        escape = false;
      });
      const detach = () => {
        node.remove();
        shadow.replaceChildren();
      };
      dispose = detach;
      const instance = monaco.create(node, {
        value: text,
        ariaContainerElement,
        ariaLabel: `${selection.path}. ${exitHint}`,
        glyphMargin: false,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollbar: { alwaysConsumeMouseWheel: false },
        scrollBeyondLastLine: false,
      });
      dispose = () => {
        try {
          instance.dispose();
        } finally {
          detach();
        }
      };
      const model = instance.getModel()!;
      // With no existing line break, use the guest's LF instead of the host OS default.
      if (model.getLineCount() === 1) model.setEOL(0 /* EndOfLineSequence.LF */);
      const value = () => model.getValue(undefined, true);
      if (value() !== text) throw new Error('Monaco cannot preserve these line endings.');
      instance.onDidChangeModelContent(() => editor.edit(selection, value()));
      editor.viewSettled(selection);
      setView({ selection, instance });
    }
    void start().catch((cause: unknown) => {
      if (abort.signal.aborted) return;
      dispose?.();
      dispose = undefined;
      editor.viewSettled(selection);
      setView({ selection, error: String(cause) });
    });
    return () => {
      abort.abort();
      dispose?.();
    };
  }, [editor, selection]);

  const current = view?.selection === selection ? view : undefined;
  useLayoutEffect(() => {
    current?.instance?.updateOptions({ theme: mode === 'dark' ? 'vs-dark' : 'vs' });
  }, [current, mode]);
  const error = current?.error ?? editor.error;
  return (
    <section aria-label="Editor" className={className} style={style} ref={themeRef(theme, style)}>
      <span style={{ whiteSpace: 'break-spaces' }}>{path ?? 'Select a file'}</span>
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
          {current?.instance && <span>{exitHint}</span>}
          <div
            ref={host}
            style={{ contain: 'size layout', height: 'var(--rifty-editor-height, 20rem)' }}
          />
        </>
      )}
    </section>
  );
}
