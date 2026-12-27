import {
  type PreviewHandle,
  type ProjectDefinition,
  type ProjectRun,
  type ProjectSession,
  type WorkbenchOptions,
  openWorkbench,
} from '@riftydev/workbench';
import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';

import { type EditorSession, type UnsavedDocument, createEditorSession } from './editor-session.ts';

export interface RiftyProviderProps {
  initialPath?: string;
  onEditorBusyChange?: (busy: boolean) => void;
  onUnsavedDocument?: (draft: UnsavedDocument) => void;
  options: WorkbenchOptions;
  project: ProjectDefinition<PreviewHandle>;
  children: ReactNode;
}

interface Project {
  editor: EditorSession;
  session: ProjectSession<PreviewHandle>;
  run: ProjectRun<PreviewHandle>;
  preview: PreviewHandle | null;
}

const Context = createContext<Project | null>(null);

export function useProject(): Project {
  const value = useContext(Context);
  if (!value) throw new Error('Mount rifty components inside <RiftyProvider>.');
  return value;
}

// React doesn't await effect cleanup. Wait only for departing providers. Two
// live providers still contend through Workbench's own page and origin claims.
let closing = Promise.resolve();

type Result = Pick<RiftyProviderProps, 'options' | 'project'> &
  ({ value: Project } | { error: unknown });

export function RiftyProvider({
  options,
  project,
  initialPath,
  onEditorBusyChange,
  onUnsavedDocument,
  children,
}: RiftyProviderProps) {
  if (typeof document === 'undefined')
    throw new Error('Mount RiftyProvider in a browser, with SSR disabled.');
  const [result, setResult] = useState<Result>();
  const active =
    result && result.options === options && result.project === project && 'value' in result
      ? result.value.editor
      : undefined;
  const busy = active?.busy ?? false;
  useLayoutEffect(() => active?.onUnsavedDocument(onUnsavedDocument), [active, onUnsavedDocument]);
  useLayoutEffect(() => {
    if (!busy) return;
    onEditorBusyChange?.(true);
    return () => onEditorBusyChange?.(false);
  }, [busy, onEditorBusyChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: initialPath only seeds a new session.
  useEffect(() => {
    let disposed = false;
    let editor: EditorSession | undefined;
    setResult(undefined);
    const opening = closing.then(() => (disposed ? undefined : openWorkbench(options)));
    async function start() {
      const workbench = await opening;
      if (!workbench || disposed) return;
      const session = await workbench.openProject(project);
      if (disposed) return;
      const run = session.run();
      editor = createEditorSession(session.documents, initialPath ?? null, () => {
        if (disposed) return;
        setResult((current) =>
          current && 'value' in current && current.value.editor === editor
            ? { ...current, value: { ...current.value } }
            : current,
        );
      });
      setResult({ options, project, value: { session, run, editor, preview: null } });
      const preview = await run.ready;
      if (disposed) return;
      setResult({ options, project, value: { session, run, editor, preview } });
      const exit = await run.exited;
      throw new Error(`Preview process exited (code ${exit.code})`);
    }
    void start().catch((error: unknown) => {
      if (!disposed) setResult({ options, project, error });
    });
    return () => {
      disposed = true;
      // close() drains even an opening project and cancels install/readiness.
      const release = opening.then(
        async (workbench) => {
          try {
            await editor?.close();
          } finally {
            await workbench?.close();
          }
        },
        () => undefined,
      );
      closing = Promise.all([
        closing,
        release.catch((error: unknown) => console.error('Workbench close failed', error)),
      ]).then(() => undefined);
    };
  }, [options, project]);
  if (!result || result.options !== options || result.project !== project) return null;
  if ('error' in result) throw result.error;
  return <Context.Provider value={result.value}>{children}</Context.Provider>;
}
