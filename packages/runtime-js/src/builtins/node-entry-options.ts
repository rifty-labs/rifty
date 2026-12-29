/**
 * A Node program's start, before any of its code: env files, then `NODE_OPTIONS` and the
 * command line's options, read once from the process it was given (`process.execArgv`, `argv`,
 * `env`) — whichever launcher made it. The one place an option takes effect.
 */
import type { FsSync } from '@riftydev/vfs';
import {
  type NodeCommandLine,
  nodeOptionGap,
  parseNodeCommandLine,
  refuseNodeCoverage,
} from '../internal/node-command-line.ts';
import {
  installNodeStartupOptions,
  nodeStartupOptions,
  tellUndelivered,
} from '../internal/node-startup-options.ts';
import { startV8Flags } from '../internal/v8-flags.ts';
import { startSourceMaps } from '../source-maps/index.ts';
import { assignMissing, readStartupEnvFiles } from './dotenv.ts';
import { readNodeEntryBootstrapIfPresent } from './node-entry-runtime-config.ts';
import { exitStateOf } from './process-lifecycle-events.ts';

interface StartingProcess {
  readonly argv?: readonly string[];
  readonly execArgv?: readonly string[];
  readonly env?: Record<string, string | undefined>;
  readonly stderr?: { write(text: string): unknown };
  removeAllListeners?(event: string): unknown;
  exit?(code: number): never;
}

/** Node's `addReadOnlyProcessAlias`: present only when the option is given. */
const PROCESS_ALIASES = [
  ['--deprecation', false, 'noDeprecation'],
  ['--warnings', false, 'noProcessWarnings'],
  ['--trace-warnings', true, 'traceProcessWarnings'],
  ['--throw-deprecation', true, 'throwDeprecation'],
  ['--trace-deprecation', true, 'traceDeprecation'],
] as const;

/** A line with `--watch`: its process runs this in place of the program, `command` as it was typed. */
export interface WatchedLine {
  readonly values: NodeCommandLine['values'];
  readonly command: readonly string[];
}

export function startNodeProcess(vfs: FsSync, cwd: string): WatchedLine | undefined {
  const current = (globalThis as { process?: StartingProcess }).process;
  // An embedder's own process was not started for this program: none of its options apply.
  const process = exitStateOf(current) === null ? undefined : current;
  const execArgv = process?.execArgv ?? [];
  // A watcher's end in `--` and its program (`classifyNodeInvocation`), which nobody typed there.
  const typed = execArgv.at(-2) === '--' ? execArgv.slice(0, -2) : execArgv;
  const env = process?.env ?? {};
  // A Worker takes no env file of its own (Node): its environment is its parent's.
  const launch = readNodeEntryBootstrapIfPresent()?.launch;
  const worker = launch?.kind === 'worker-thread';
  const files = worker
    ? {}
    : readStartupEnvFiles(vfs, cwd, [...typed, ...(process?.argv?.slice(1) ?? [])], (text) =>
        process?.stderr?.write(text),
      );
  const refused = typeof files === 'string' ? files : null;
  const found = typeof files === 'string' ? {} : files;
  const { values, positionals, error, gap, undelivered, exposeGc } = parseNodeCommandLine(
    execArgv,
    env.NODE_OPTIONS ?? found.NODE_OPTIONS,
  );
  const message = refused ?? error;
  if (message !== null) {
    process?.stderr?.write(message);
    process?.exit?.(9);
  }
  if (gap !== null) throw nodeOptionGap(gap);
  // Before the files: Node writes no coverage for a setting it reads from one.
  if (!worker) refuseNodeCoverage(env);
  // The program is behind the line's options (`classifyNodeInvocation`); a Worker takes no `--watch`.
  const [program] = worker || values.get('--watch') !== true ? [] : positionals;
  // Named after the program only, a file gives its NODE_OPTIONS and nothing else (Node). A watcher
  // leaves them to its child, which reads them anew.
  const named = values.has('--env-file') || values.has('--env-file-if-exists');
  if (named && program === undefined) assignMissing(env, found);
  // Node runs a Worker's program whatever `--check` says.
  installNodeStartupOptions(
    worker ? new Map([...values].filter(([name]) => name !== '--check')) : values,
    // A watcher loads no module of a program.
    env.WATCH_REPORT_DEPENDENCIES && program === undefined
      ? worker
        ? 'thread'
        : 'process'
      : undefined,
  );
  startSourceMaps(nodeStartupOptions().sourceMaps);
  // V8's flags are the process's: a thread finds them as they are, not as its line has them.
  startV8Flags(launch?.kind === 'worker-thread' ? launch.exposeGc === true : exposeGc);
  // A Worker's own were told where it was made, its parent's by the parent, a watcher's by its child.
  if (program === undefined)
    tellUndelivered(undelivered, (text) => worker || process?.stderr?.write(text));
  if (process === undefined) return undefined;
  for (const [option, given, name] of PROCESS_ALIASES) {
    if (values.get(option) !== given) continue;
    Object.defineProperty(process, name, {
      value: true,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  }
  // The default printer is the one listener a process starts with.
  if (values.get('--warnings') === false || env.NODE_NO_WARNINGS === '1')
    process.removeAllListeners?.('warning');
  const title = values.get('--title');
  if (title !== undefined) Reflect.set(process, 'title', title);
  const frames = values.get('--stack-trace-limit');
  if (frames !== undefined) Error.stackTraceLimit = Number(frames);
  if (program === undefined) return undefined;
  return { values, command: [program, ...(process.argv?.slice(2) ?? [])] };
}
