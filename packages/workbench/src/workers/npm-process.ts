/**
 * `npm` as a process of a guest: every path to it (its name, `sh -c`, `npm_execpath`) starts
 * `node <NPM_CLI> <args>`, and this decides on that entry, by the table a typed `npm` uses
 * (npm-route.ts), who answers. The original's files are mounted only when it does.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { NPM_CLI } from '../glue/npm-entry.ts';
import { isGlobalInstall, routeNpm } from '../glue/npm-route.ts';
import type { NpmInstallCall } from './npm-install-route.ts';

export interface NpmProcessHost {
  /** Mounts the npm image, once per project; absent without one. */
  readonly mount?: () => void;
  /** The owner's answers to `npm install`, `ci` and `uninstall`. */
  readonly install: NpmInstallCall;
}

/** The exit code of an entry `isNpmEntry` names when rifty answers it; `undefined`: node runs it. */
export async function enterNpm(
  entry: string,
  proc: NodeJS.Process,
  host: NpmProcessHost,
): Promise<number | undefined> {
  const args = proc.argv.slice(2);
  const route = entry === NPM_CLI ? routeNpm(args) : ({ by: 'original' } as const);
  const { mount } = host;
  try {
    if (route.by === 'refusal') throw npmRefusal(route.command, route.instead);
    if (route.by === 'original' && mount !== undefined) {
      mount();
      return undefined;
    }
    if (entry !== NPM_CLI) throw npmImageMissing('npx');
    const { runNpmHere } = await import('./npm-process-run.ts');
    try {
      return await runNpmHere(args, proc, host.install);
    } catch (error) {
      if (mount === undefined || !isGlobalInstall(error)) throw error;
      mount();
      return undefined;
    }
  } catch (error) {
    proc.stderr.write(`npm: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

export function npmRefusal(command: string, instead: string): NotImplementedError {
  return new NotImplementedError(
    `npm.${command.replace(' ', '-')}`,
    `it changes the tree npm install keeps the record of; ${instead}`,
  );
}

function npmImageMissing(command: string): NotImplementedError {
  return new NotImplementedError(command, 'it needs the npm image (npmImageUrl)');
}
