/**
 * A Node program's start, before any of its code: env files, then `NODE_OPTIONS` and the
 * command line's options, read once from the process it was given (`process.execArgv`, `argv`,
 * `env`) — whichever launcher made it. The one place an option takes effect.
 */
import type { FsSync } from '@riftydev/vfs';
import {
  nodeCoverageGap,
  nodeOptionGap,
  parseNodeCommandLine,
} from '../internal/node-command-line.ts';
import {
  installNodeStartupOptions,
  nodeStartupOptions,
  tellUndelivered,
} from '../internal/node-startup-options.ts';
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

export function startNodeProcess(vfs: FsSync, cwd: string): void {
  const current = (globalThis as { process?: StartingProcess }).process;
  // An embedder's own process was not started for this program: none of its options apply.
  const process = exitStateOf(current) === null ? undefined : current;
  const execArgv = process?.execArgv ?? [];
  const env = process?.env ?? {};
  // A Worker takes no env file of its own (Node): its environment is its parent's.
  const worker = readNodeEntryBootstrapIfPresent()?.launch.kind === 'worker-thread';
  const files = worker
    ? {}
    : readStartupEnvFiles(vfs, cwd, [...execArgv, ...(process?.argv?.slice(1) ?? [])], (text) =>
        process?.stderr?.write(text),
      );
  const refused = typeof files === 'string' ? files : null;
  const found = typeof files === 'string' ? {} : files;
  const { values, error, gap, undelivered } = parseNodeCommandLine(
    execArgv,
    env.NODE_OPTIONS ?? found.NODE_OPTIONS,
  );
  const message = refused ?? error;
  if (message !== null) {
    process?.stderr?.write(message);
    process?.exit?.(9);
  }
  if (gap !== null) throw nodeOptionGap(gap);
  // Named after the program only, a file gives its NODE_OPTIONS and nothing else (Node).
  if (values.has('--env-file') || values.has('--env-file-if-exists')) assignMissing(env, found);
  const coverage = !worker && nodeCoverageGap(env);
  if (coverage) {
    process?.stderr?.write(`${coverage.stack}\n`);
    process?.exit?.(1);
  }
  // Node runs a Worker's program whatever `--check` says.
  installNodeStartupOptions(
    worker ? new Map([...values].filter(([name]) => name !== '--check')) : values,
  );
  startSourceMaps(nodeStartupOptions().sourceMaps);
  // A Worker's own were told where it was made, its parent's by the parent.
  tellUndelivered(undelivered, (text) => worker || process?.stderr?.write(text));
  if (process === undefined) return;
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
}
