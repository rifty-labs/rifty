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
  useRef,
  useState,
} from 'react';

export interface RiftyProviderProps {
  options: WorkbenchOptions;
  project: ProjectDefinition<PreviewHandle>;
  /** Optional local display of untrusted terminal output when startup fails. */
  onStartupFailureOutput?: (output: string) => void;
  children: ReactNode;
}

interface Project {
  session: ProjectSession<PreviewHandle>;
  run: ProjectRun<PreviewHandle>;
  preview: PreviewHandle | null;
  output: () => string;
}

const Context = createContext<Project | null | undefined>(undefined);

export function useProject(): Project | null {
  const value = useContext(Context);
  if (value === undefined) throw new Error('Mount rifty components inside <RiftyProvider>.');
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
  onStartupFailureOutput,
  children,
}: RiftyProviderProps) {
  if (typeof document === 'undefined')
    throw new Error('Mount RiftyProvider in a browser, with SSR disabled.');
  const [result, setResult] = useState<Result>();
  const reportOutput = useRef(onStartupFailureOutput);
  useLayoutEffect(() => {
    reportOutput.current = onStartupFailureOutput;
  }, [onStartupFailureOutput]);
  useEffect(() => {
    let disposed = false;
    let detach: (() => void) | undefined;
    setResult(undefined);
    const opening = closing.then(() => (disposed ? undefined : openWorkbench(options)));
    async function start() {
      const workbench = await opening;
      if (!workbench || disposed) return;
      const session = await workbench.openProject(project);
      if (disposed) return;
      const run = session.run();
      // attach() is live only. Capture from run claim, before React commits
      // or a view imports xterm. Retain a bounded tail for later views.
      const limit = 1_000_000;
      let history = '';
      detach = run.terminal.attach((chunk) => {
        history += chunk;
        if (history.length > limit) {
          history = `[earlier output omitted]\n${history.slice(-limit / 2)}`;
        }
      });
      const value = { session, run, output: () => history };
      setResult({ options, project, value: { ...value, preview: null } });
      const preview = await run.ready.catch((error: unknown) => {
        // Keep guest data separate from exceptions sent to error reporting.
        if (!disposed && history) {
          try {
            reportOutput.current?.(history.slice(-2048));
          } catch {
            console.error('onStartupFailureOutput failed');
          }
        }
        throw error;
      });
      if (disposed) return;
      setResult({ options, project, value: { ...value, preview } });
      const exit = await run.exited;
      throw new Error(`Preview process exited (code ${exit.code})`);
    }
    void start().catch((error: unknown) => {
      if (!disposed) setResult({ options, project, error });
    });
    return () => {
      disposed = true;
      detach?.();
      // close() drains even an opening project and cancels install/readiness.
      const release = opening.then(
        (workbench) => workbench?.close(),
        () => undefined,
      );
      closing = Promise.all([
        closing,
        release.catch((error: unknown) => console.error('Workbench close failed', error)),
      ]).then(() => undefined);
    };
  }, [options, project]);
  const current = result?.options === options && result.project === project ? result : null;
  if (current && 'error' in current) throw current.error;
  return <Context.Provider value={current?.value ?? null}>{children}</Context.Provider>;
}
