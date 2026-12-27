import { FileConflictError, type ProjectFileEntry, type ProjectFiles } from '@riftydev/workbench';
import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { type EditorSession, isExcludedPath } from './editor-session.ts';
import { useProject } from './provider.tsx';

export interface RiftyFileTreeProps {
  className?: string;
  style?: CSSProperties;
}

type Action = { kind: 'create' } | { kind: 'rename' | 'delete'; source: ProjectFileEntry };

const pathStyle = { whiteSpace: 'break-spaces' } as const;

function basename(path: string) {
  return path.slice(path.lastIndexOf('/') + 1);
}

function directory(path: string) {
  return path.slice(0, path.lastIndexOf('/') + 1);
}

function describe(error: unknown) {
  if (error instanceof FileConflictError) {
    if (error.expectedVersion === null) return `${error.path} already exists.`;
    return `${error.path} changed. Review it before trying again.`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function RiftyFileTree(props: RiftyFileTreeProps) {
  const project = useProject();
  return project ? (
    <FileTreeView {...props} files={project.session.files} editor={project.editor} />
  ) : null;
}

function FileTreeView({
  files,
  editor,
  className,
  style,
}: RiftyFileTreeProps & { files: ProjectFiles; editor: EditorSession }) {
  const [snapshot, setSnapshot] = useState(() => files.snapshot());
  const [action, setAction] = useState<Action>();
  const pending = editor.filePending;
  const [validation, setError] = useState<string>();
  const error = validation ?? (editor.fileFailure ? describe(editor.fileFailure) : undefined);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  const disabled = editor.busy;
  const { path, version } = editor;
  const selected = snapshot.entries.find((entry) => entry.path === path && entry.kind === 'file');
  const stale = selected && version !== null && version !== selected.version;
  const unread = editor.mounted && version === null;
  const confirmDisabled = disabled || (action?.kind !== 'create' && unread);

  useEffect(() => files.subscribe(setSnapshot), [files]);
  useEffect(() => {
    if (!path) return;
    let ancestor = root.current?.querySelector('[aria-current]')?.closest('details');
    while (ancestor && root.current?.contains(ancestor)) {
      ancestor.open = true;
      ancestor = ancestor.parentElement?.closest('details');
    }
  }, [path]);
  useEffect(() => {
    if (action) input.current?.select();
  }, [action]);

  useEffect(() => {
    if (!path || selected || disabled || editor.path !== path) return;
    if (isExcludedPath(path, snapshot)) return;
    try {
      editor.selectPath(null);
      setAction(undefined);
      setError(`${path} is no longer a project file.`);
    } catch (cause) {
      setError(describe(cause));
    }
  }, [editor, path, selected, disabled, snapshot]);

  function begin(next?: Action) {
    editor.clearFileFailure();
    setError(undefined);
    setAction(next);
  }

  function open(path: string) {
    begin();
    try {
      editor.selectPath(path);
    } catch (cause) {
      setError(describe(cause));
    }
  }

  async function apply() {
    if (!action || confirmDisabled) return;
    const name = input.current?.value ?? '';
    if (action.kind !== 'delete') {
      const invalid = name
        .split('/')
        .some((part) => !part.trim() || part === '.' || part === '..' || part.includes('\0'));
      if (invalid || (action.kind === 'rename' && name.includes('/'))) {
        setError('Enter a valid file name.');
        return;
      }
      const parent = directory(`/${name}`).slice(0, -1);
      if (
        parent &&
        !snapshot.entries.some((entry) => entry.kind === 'dir' && entry.path === parent)
      ) {
        setError('Choose an existing source directory.');
        return;
      }
    }
    if (action.kind !== 'create' && action.source.path !== editor.path) {
      setAction(undefined);
      setError('Selection changed. Select the file again.');
      return;
    }
    begin();
    try {
      await editor.changeFile(files, async () => {
        if (action.kind === 'create') {
          return (await files.writeFile(`/${name}`, new Uint8Array(), { expectedVersion: null }))
            .path;
        }
        // Only the version seen when the user began this action is authorized.
        const { path, version } = action.source;
        if (action.kind === 'rename') {
          return (
            await files.rename(path, directory(path) + name, {
              expectedSourceVersion: version,
              expectedTargetVersion: null,
            })
          ).path;
        }
        await files.remove(path, { expectedVersion: version });
        return null;
      });
    } catch (cause) {
      setError(describe(cause));
    }
  }

  const children = new Map<string, ProjectFileEntry[]>();
  for (const entry of snapshot.entries) {
    if (entry.path === '/') continue;
    const key = directory(entry.path);
    const siblings = children.get(key) ?? [];
    siblings.push(entry);
    children.set(key, siblings);
  }

  function listing(parent: string) {
    return (
      <ul>
        {children.get(parent)?.map(({ kind, path }) => (
          <li key={path}>
            {kind === 'dir' ? (
              <details open>
                <summary style={pathStyle}>{basename(path)}</summary>
                {listing(`${path}/`)}
              </details>
            ) : kind === 'file' ? (
              <button
                type="button"
                disabled={disabled}
                aria-current={editor.path === path || undefined}
                style={pathStyle}
                onClick={() => open(path)}
              >
                {basename(path)}
              </button>
            ) : (
              <span style={pathStyle}>{basename(path)} (link)</span>
            )}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section
      ref={root}
      aria-label="Project files"
      aria-busy={pending}
      className={className}
      style={
        style?.all || style?.color
          ? style
          : { ...style, color: 'var(--rifty-files-color, revert-layer)' }
      }
    >
      <button type="button" disabled={disabled} onClick={() => begin({ kind: 'create' })}>
        New file
      </button>
      {selected && (
        <>
          <button
            type="button"
            disabled={disabled || stale || unread}
            onClick={() => begin({ kind: 'rename', source: selected })}
          >
            Rename
          </button>
          <button
            type="button"
            disabled={disabled || stale || unread}
            onClick={() => begin({ kind: 'delete', source: selected })}
          >
            Delete
          </button>
        </>
      )}
      {action && (
        <div key={action.kind}>
          {action.kind === 'delete' ? (
            <span style={pathStyle}>Delete {action.source.path}?</span>
          ) : (
            <input
              aria-label="File name"
              placeholder={action.kind === 'create' ? 'e.g. src/example.ts' : undefined}
              ref={input}
              disabled={confirmDisabled}
              defaultValue={action.kind === 'rename' ? basename(action.source.path) : ''}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void apply();
                }
                if (event.key === 'Escape') begin();
              }}
            />
          )}
          <button type="button" disabled={confirmDisabled} onClick={() => void apply()}>
            {action.kind === 'delete'
              ? 'Confirm delete'
              : action.kind === 'create'
                ? 'Create'
                : 'Confirm rename'}
          </button>
          <button type="button" onClick={() => begin()}>
            Cancel
          </button>
        </div>
      )}
      {pending && <output>Updating files…</output>}
      {error && (
        <p role="alert" style={pathStyle}>
          {error}
        </p>
      )}
      {stale && !disabled && (
        <output style={pathStyle}>{editor.path} changed. Reopen the file to refresh it.</output>
      )}
      {listing('/')}
    </section>
  );
}
