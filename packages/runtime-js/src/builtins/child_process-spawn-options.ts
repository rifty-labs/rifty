/**
 * The options Node 24.16.0 hands to `ChildProcess.prototype.spawn` and to `process.binding('spawn_sync').spawn`,
 * read back after a program that replaced either of them (nyc) has changed them.
 */
import { snapshotChildEnvironment } from './child_process-worker.ts';

export interface ProcessSpawnOptions {
  readonly file: string;
  /** From `argv[0]` on. */
  readonly args?: readonly string[];
  /** `key=value`; absent: the parent's environment. */
  readonly envPairs?: readonly string[];
  readonly cwd?: string;
  readonly [option: string]: unknown;
}

/** Node's end of `normalizeSpawnArguments`: the caller's options, these over them, in its key order. */
export function spawnOptions(
  file: string,
  args: readonly string[],
  given: {
    readonly cwd?: string;
    readonly env?: Record<string, string> | undefined;
    readonly argv0?: unknown;
    readonly detached?: unknown;
    readonly windowsHide?: unknown;
    readonly windowsVerbatimArguments?: unknown;
  },
  inherited: Record<string, string>,
): ProcessSpawnOptions {
  const env = snapshotChildEnvironment(given.env, inherited);
  // Here alone, as Node: the program's own call hands it down, to measure a child with an environment of its own.
  const { NODE_V8_COVERAGE } = inherited;
  if (NODE_V8_COVERAGE && !Object.hasOwn(given.env ?? inherited, 'NODE_V8_COVERAGE'))
    env.NODE_V8_COVERAGE = NODE_V8_COVERAGE;
  return {
    ...given,
    args: [(given.argv0 as string | undefined) ?? file, ...args],
    cwd: given.cwd as string,
    detached: !!given.detached,
    envPairs: Object.entries(env).map(([key, value]) => `${key}=${value}`),
    file,
    windowsHide: !!given.windowsHide,
    windowsVerbatimArguments: !!given.windowsVerbatimArguments,
  };
}

/** The first pair of a name counts, as for `getenv`. */
export function environmentOf(pairs: unknown): Record<string, string> | undefined {
  if (!Array.isArray(pairs)) return undefined;
  const env = new Map<string, string>();
  for (const pair of pairs.map(String)) {
    const at = pair.indexOf('=');
    const key = pair.slice(0, at);
    if (at > 0 && !env.has(key)) env.set(key, pair.slice(at + 1));
  }
  return Object.fromEntries(env);
}
