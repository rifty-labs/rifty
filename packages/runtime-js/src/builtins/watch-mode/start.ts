import { groupHooks } from '../../internal/group-hooks.ts';
import { nodeOptionGap } from '../../internal/node-command-line.ts';
import { nodeError } from '../../internal/node-validators.ts';
import type { ModuleLoader } from '../../module-loader/loader.ts';
import type { WatchedLine } from '../node-entry-options.ts';
import { shouldColorize } from '../tty-colors.ts';
import { watchModeFromFile } from './from-file.ts';
import type { WatchHost } from './watch-program.ts';

const ERR_UNKNOWN_SIGNAL = nodeError(
  TypeError,
  'ERR_UNKNOWN_SIGNAL',
  (_self: Error, signal: string) => `Unknown signal: ${signal}`,
);

/** `node --watch <program>` (ADR-0734): this process watches, the program is its child. */
export function startWatchMode(loader: ModuleLoader, line: WatchedLine): void {
  // A realm that starts no process (the isolate).
  if (groupHooks.childProcess === undefined) throw nodeOptionGap('--watch');
  const { process } = globalThis;
  const builtin = <T>(name: string) => loader.require(`node:${name}`) as T;
  const signals = builtin<typeof import('node:os')>('os').constants.signals;
  const given = (line.values.get('--watch-kill-signal') as string | undefined) ?? 'SIGTERM';
  const killSignal = given.toUpperCase() as NodeJS.Signals;
  if (!Object.hasOwn(signals, killSignal)) throw new ERR_UNKNOWN_SIGNAL(given);
  watchModeFromFile().runWatchMode({
    childProcess: builtin<WatchHost['childProcess']>('child_process'),
    fs: builtin<WatchHost['fs']>('fs'),
    path: builtin<WatchHost['path']>('path'),
    url: builtin<WatchHost['url']>('url'),
    util: builtin<WatchHost['util']>('util'),
    killSignal,
    process,
    ...line,
    colorize: Boolean(shouldColorize(process.stderr)),
  });
}
