import { type ProcessExit, shellCommandExitCode } from '@riftydev/shell';
import type {
  TerminalCompletionResult,
  TerminalRawInput,
  TerminalTypeahead,
} from '@riftydev/terminal';
import {
  ClosedHandleError,
  type ProjectRun,
  ProjectRunExitedBeforeReadyError,
  type ProjectSession,
  type ProjectTerminal,
  type ProjectTerminalRun,
} from '@riftydev/workbench';

export interface TerminalSessionSnapshot {
  readonly id: string;
  readonly title: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly status: 'idle' | 'running';
  readonly exitCode?: number;
  readonly lastCommand?: string;
}

const MAX_PENDING_CHARS = 1_000_000;
const OMITTED_OUTPUT = '[earlier terminal output omitted before the panel mounted]\n';

export type TerminalCommandPresenter = (
  line: string,
  execute: (
    line: string,
    dimensions: { readonly cols: number; readonly rows: number },
  ) => Promise<number>,
) => Promise<number>;

type ActiveRun = Pick<ProjectTerminalRun, 'exited' | 'signal' | 'stop' | 'close'>;

interface UiTerminal {
  readonly id: string;
  readonly title: string;
  readonly terminal: ProjectTerminal;
  readonly detach: () => void;
  writer: ((chunk: string, stream?: 'stdout' | 'stderr') => void) | null;
  pending: { readonly chunk: string; readonly stream: 'stdout' | 'stderr' }[];
  pendingChars: number;
  status: 'idle' | 'running';
  exitCode?: number;
  lastCommand?: string;
  activeRun: ActiveRun | null;
  resizeAfterRun?: { cols: number; rows: number };
  closed: boolean;
  presenter?: TerminalCommandPresenter;
}

export interface PlaygroundProjectRunUi {
  readonly id: string;
  stoppedDuringStartup(error: unknown): boolean;
  readonly ready: Promise<unknown>;
  readonly exited: Promise<ProcessExit>;
}

export type PlaygroundProjectLifecyclePresentation = {
  readonly kind: 'node-cli';
  readonly displayName: string;
};

export interface PlaygroundTerminalUi {
  sessions(): readonly TerminalSessionSnapshot[];
  subscribe(listener: (sessions: readonly TerminalSessionSnapshot[]) => void): () => void;
  activeSessionId(): string;
  /** False once the user closed the tab (a hang-up) or the UI is disposed. */
  isOpen(id: string): boolean;
  /** The tab `startProject` opened; `''` before. */
  projectTabId(): string;
  select(id: string): void;
  startProject(
    title?: string,
    lifecycle?: PlaygroundProjectLifecyclePresentation,
  ): PlaygroundProjectRunUi;
  stopProject(): Promise<ProcessExit | undefined>;
  /** Adopt a public terminal from this ProjectSession into the ordinary UI owner. */
  createSession(title?: string, terminal?: ProjectTerminal): TerminalSessionSnapshot;
  attach(id: string, writer: (chunk: string, stream?: 'stdout' | 'stderr') => void): void;
  bindPresenter(id: string, presenter: TerminalCommandPresenter): () => void;
  presentLine(id: string, line: string, signal?: AbortSignal): Promise<number>;
  runLine(
    id: string,
    line: string,
    dimensions?: {
      readonly cols?: number;
      readonly rows?: number;
      readonly signal?: AbortSignal;
      /** The line the user typed: its run reads this terminal (ADR-0619). */
      readonly stdinIsTTY?: true;
      /** With `stdinIsTTY`: the prompt's rest goes to the run, its unread input back. */
      readonly typeahead?: TerminalTypeahead;
    },
  ): Promise<number>;
  complete(id: string, line: string, cursor: number): Promise<TerminalCompletionResult | null>;
  write(id: string, data: TerminalRawInput): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  /** Ctrl-C or Ctrl-\ for the tab's run: its programs decide. */
  signal(id: string, signal: 'SIGINT' | 'SIGQUIT'): void;
  stop(id: string): Promise<ProcessExit | undefined>;
  closeSession(id: string): Promise<void>;
  dispose(): Promise<void>;
}

function positiveDimension(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`Terminal ${label} must be a positive safe integer`);
  }
  return value;
}

/** UI state only; PTY, shell, cwd and process lifetime remain inside ProjectTerminal. */
export function createPlaygroundTerminalUi(session: ProjectSession<unknown>): PlaygroundTerminalUi {
  const terminals = new Map<string, UiTerminal>();
  const listeners = new Set<(sessions: readonly TerminalSessionSnapshot[]) => void>();
  let nextId = 1;
  let nextTitle = 1;
  let activeId = '';
  let disposed = false;
  let disposePromise: Promise<void> | null = null;
  let primaryRun: { run: ProjectRun<unknown>; stopRequested: boolean } | null = null;
  let primaryId = '';

  const snapshot = (terminal: UiTerminal): TerminalSessionSnapshot => {
    const ownerState = terminal.terminal.snapshot();
    return {
      id: terminal.id,
      title: terminal.title,
      cwd: ownerState.cwd,
      env: { ...ownerState.env },
      status: terminal.status,
      ...(terminal.exitCode === undefined ? {} : { exitCode: terminal.exitCode }),
      ...(terminal.lastCommand ? { lastCommand: terminal.lastCommand } : {}),
    };
  };

  const snapshots = (): readonly TerminalSessionSnapshot[] =>
    Object.freeze([...terminals.values()].filter(({ closed }) => !closed).map(snapshot));

  const publish = (): void => {
    const current = snapshots();
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch (error) {
        globalThis.reportError?.(error);
      }
    }
  };

  const assertOpen = (): void => {
    if (disposed) throw new Error('Playground terminal UI is closed');
  };

  const get = (id: string): UiTerminal => {
    assertOpen();
    const terminal = terminals.get(id);
    if (terminal === undefined || terminal.closed) throw new Error(`Unknown terminal ${id}`);
    return terminal;
  };

  const buffer = (state: UiTerminal, chunk: string, stream: 'stdout' | 'stderr'): void => {
    if (state.writer !== null) {
      state.writer(chunk, stream);
      return;
    }
    state.pending.push({ chunk, stream });
    state.pendingChars += chunk.length;
    let omitted = false;
    while (state.pendingChars > MAX_PENDING_CHARS && state.pending.length > 0) {
      const removed = state.pending.shift();
      if (removed === undefined) break;
      state.pendingChars -= removed.chunk.length;
      omitted = true;
    }
    if (omitted && state.pending[0]?.chunk !== OMITTED_OUTPUT) {
      state.pending.unshift({ chunk: OMITTED_OUTPUT, stream: 'stderr' });
      state.pendingChars += OMITTED_OUTPUT.length;
    }
  };

  const add = (terminal: ProjectTerminal, title?: string, initialOutput = ''): UiTerminal => {
    assertOpen();
    const id = `project-terminal-${String(nextId++)}`;
    const state = {
      id,
      title: title ?? `Terminal ${String(nextTitle++)}`,
      terminal,
      detach: () => {},
      writer: null,
      pending: initialOutput === '' ? [] : [{ chunk: initialOutput, stream: 'stdout' as const }],
      pendingChars: initialOutput.length,
      status: 'idle' as const,
      activeRun: null,
      closed: false,
    } satisfies UiTerminal;
    const detach = terminal.attach((chunk, stream) => buffer(state, chunk, stream));
    Object.defineProperty(state, 'detach', { value: detach, enumerable: true });
    terminals.set(id, state);
    if (activeId === '') activeId = id;
    publish();
    return state;
  };

  const settle = async (
    state: UiTerminal,
    run: ActiveRun,
    exited: Promise<ProcessExit>,
    lifecycle?: PlaygroundProjectLifecyclePresentation,
    authoritativeExitCode?: Promise<number>,
  ): Promise<ProcessExit> => {
    let exit: ProcessExit;
    let exitCode: number | undefined;
    try {
      if (authoritativeExitCode === undefined) {
        exit = await exited;
      } else {
        [exit, exitCode] = await Promise.all([exited, authoritativeExitCode]);
      }
      if (lifecycle?.kind === 'node-cli') {
        buffer(
          state,
          `[cli] completed with exit code ${String(exitCode ?? shellCommandExitCode(exit))}\n`,
          'stdout',
        );
      }
    } finally {
      try {
        await run.close();
        const size = state.resizeAfterRun;
        if (size && !state.closed) await state.terminal.resize(size.cols, size.rows);
      } finally {
        if (state.activeRun === run) {
          state.resizeAfterRun = undefined;
          state.activeRun = null;
          state.status = 'idle';
          publish();
        }
      }
    }
    state.exitCode = exitCode ?? exit.code ?? undefined;
    publish();
    return exit;
  };

  const ui: PlaygroundTerminalUi = {
    sessions: snapshots,

    subscribe(listener) {
      assertOpen();
      listeners.add(listener);
      listener(snapshots());
      return () => listeners.delete(listener);
    },

    activeSessionId: () => activeId,

    isOpen: (id) => terminals.get(id)?.closed === false,

    projectTabId: () => primaryId,

    select(id) {
      get(id);
      activeId = id;
      publish();
    },

    startProject(title, lifecycle) {
      assertOpen();
      const previous = terminals.get(primaryId);
      if (previous?.activeRun) throw new Error(`Terminal ${primaryId} is busy`);
      const run = session.run();
      const primary = { run, stopRequested: false };
      primaryRun = primary;
      const initialOutput =
        lifecycle?.kind === 'node-cli' ? `cli: running ${lifecycle.displayName}\n` : '';
      // A session reuses its primary terminal across runs. Keep its writer and scrollback.
      const state =
        previous?.terminal === run.terminal
          ? previous
          : add(run.terminal, title ?? 'Project', initialOutput);
      if (state === previous && initialOutput) buffer(state, initialOutput, 'stdout');
      primaryId = state.id;
      state.lastCommand = undefined;
      state.exitCode = undefined;
      state.status = 'running';
      state.activeRun = run;
      activeId = state.id;
      publish();
      const exited = settle(state, run, run.exited, lifecycle);
      void exited.catch(() => {});
      return Object.freeze({
        id: state.id,
        ready: run.ready,
        exited,
        stoppedDuringStartup(error: unknown) {
          // Before admission Stop closes the handle. After admission it ends the process.
          return (
            primary.stopRequested &&
            (error instanceof ClosedHandleError ||
              error instanceof ProjectRunExitedBeforeReadyError)
          );
        },
      });
    },

    stopProject() {
      assertOpen();
      if (!primaryRun) return Promise.resolve(undefined);
      primaryRun.stopRequested = true;
      return primaryRun.run.stop();
    },

    createSession(title, terminal) {
      const state = add(terminal ?? session.terminals.open(), title);
      activeId = state.id;
      publish();
      return snapshot(state);
    },

    attach(id, writer) {
      const state = get(id);
      state.writer = writer;
      for (const item of state.pending) writer(item.chunk, item.stream);
      state.pending = [];
      state.pendingChars = 0;
    },

    bindPresenter(id, presenter) {
      const state = get(id);
      state.presenter = presenter;
      return () => {
        if (state.presenter === presenter) state.presenter = undefined;
      };
    },

    async presentLine(id, line, signal) {
      signal?.throwIfAborted();
      const state = get(id);
      if (!state.presenter) throw new Error(`Terminal ${id} presentation is not mounted`);
      return state.presenter(line, (submitted, dimensions) =>
        ui.runLine(id, submitted, { ...dimensions, signal }),
      );
    },

    async runLine(id, line, dimensions = {}) {
      const state = get(id);
      const { typeahead } = dimensions;
      if (line.trim().length === 0 && (!dimensions.stdinIsTTY || state.activeRun !== null)) {
        typeahead?.hand(typeahead.ahead); // nothing runs: the next prompt reads on
        return 0;
      }
      if (state.activeRun !== null) throw new Error(`Terminal ${id} is busy`);
      const cols = dimensions.cols ?? 80;
      const rows = dimensions.rows ?? 24;
      await state.terminal.resize(positiveDimension(cols, 'cols'), positiveDimension(rows, 'rows'));
      dimensions.signal?.throwIfAborted();
      const run = dimensions.stdinIsTTY
        ? state.terminal.run(line, { stdinIsTTY: true, typedAhead: typeahead?.ahead })
        : state.terminal.run(line);
      // Resolves before `exited`: handed before the prompt returns.
      void run.unread.then((unread) => typeahead?.hand(unread));
      state.activeRun = run;
      state.status = 'running';
      // A tab can name a simple command without exposing arguments or assignments.
      state.lastCommand = /^\s*([A-Za-z][\w.+-]{0,31})(?=\s|$)/u.exec(line)?.[1];
      state.exitCode = undefined;
      publish();
      await settle(
        state,
        run,
        run.ready.then(() => run.exited),
        undefined,
        run.exitCode,
      );
      return run.exitCode;
    },

    complete: (id, line, cursor) => get(id).terminal.complete(line, cursor),

    write: (id, data) => get(id).terminal.write(data),

    async resize(id, cols, rows) {
      const state = get(id);
      const run = state.activeRun;
      state.resizeAfterRun = undefined;
      try {
        await state.terminal.resize(
          positiveDimension(cols, 'cols'),
          positiveDimension(rows, 'rows'),
        );
      } catch (error) {
        if (!(error instanceof ClosedHandleError)) throw error;
        if (state.closed) return;
        if (!run || run !== state.activeRun) throw error;
        // Losing the preview can resize xterm during SIGTERM. The terminal outlives the run.
        state.resizeAfterRun = { cols, rows };
      }
    },

    signal(id, signal) {
      get(id).activeRun?.signal(signal);
    },

    stop(id) {
      const run = get(id).activeRun;
      return run === null ? Promise.resolve(undefined) : run.stop();
    },

    // Closing a busy tab hangs its run up (`ProjectTerminal.close`), as closing a terminal window.
    // A hang-up closes cleanly in every phase: a rejection is a real owner close failure.
    async closeSession(id) {
      const state = get(id);
      if (id === primaryId) primaryRun = null;
      const visualOrder = [...terminals.values()]
        .filter(({ closed }) => !closed)
        .map((terminal) => terminal.id);
      const closingIndex = visualOrder.indexOf(id);
      const fallbackOrder = [
        ...visualOrder.slice(0, closingIndex).reverse(),
        ...visualOrder.slice(closingIndex + 1),
      ];
      state.closed = true;
      state.detach();
      terminals.delete(id);
      if (activeId === id) {
        activeId =
          fallbackOrder.find((candidate) => terminals.get(candidate)?.closed === false) ??
          [...terminals.values()].find(({ closed }) => !closed)?.id ??
          '';
      }
      publish();
      await state.terminal.close();
    },

    dispose() {
      if (disposePromise !== null) return disposePromise;
      disposed = true;
      for (const state of terminals.values()) {
        state.detach();
        state.writer = null;
        state.pending = [];
        state.pendingChars = 0;
        state.activeRun = null;
        state.closed = true;
      }
      terminals.clear();
      listeners.clear();
      primaryRun = null;
      activeId = '';
      disposePromise = Promise.resolve();
      return disposePromise;
    },
  };

  return Object.freeze(ui);
}
