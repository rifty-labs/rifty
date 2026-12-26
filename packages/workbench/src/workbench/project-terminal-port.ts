import type { ProcessExit, ShellCompletionResult } from '@riftydev/shell';
import type { PtySignalName } from '../glue/pty-protocol.ts';
import type { ProjectTerminalSnapshot } from './project-terminal-state.ts';

export interface ProjectTerminalPortState {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface ProjectTerminalExecOptions {
  readonly cols: number;
  readonly rows: number;
  readonly isTTY: boolean;
  readonly stdinIsTTY?: true;
  readonly typedAhead?: Uint8Array;
  readonly onChunk: (chunk: string, stream: 'stdout' | 'stderr') => void;
  readonly onStart?: (rid: string) => void;
}

export interface ProjectTerminalPort {
  readonly closed: Promise<unknown>;
  isAlive(): boolean;
  openSession(sid: string, initialState?: ProjectTerminalPortState): Promise<void>;
  snapshot(sid: string): ProjectTerminalSnapshot;
  complete(sid: string, line: string, cursor: number): Promise<ShellCompletionResult | null>;
  execResult(
    sid: string,
    line: string,
    options: ProjectTerminalExecOptions,
  ): Promise<{
    readonly exitCode: number;
    readonly exit: ProcessExit;
    readonly unread?: Uint8Array;
  }>;
  writeStdin(sid: string, rid: string, data: Uint8Array): Promise<void>;
  endStdin(sid: string, rid: string): Promise<void>;
  resizeSession(sid: string, cols: number, rows: number): Promise<void>;
  resize(sid: string, rid: string, cols: number, rows: number): Promise<void>;
  signal(sid: string, rid: string, signal: PtySignalName): void;
  closeSession(sid: string, cancellation?: Error): Promise<void>;
}
