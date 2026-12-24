/**
 * `npm` as a process of a guest: every path to it (its name, `sh -c`, `npm_execpath`) starts
 * `node <NPM_CLI> <args>`, and this decides on that entry, by the table a typed `npm` uses
 * (npm-route.ts), who answers. The original's files are mounted only when it does.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { NPM_CLI, NPM_ROOT, NPX_CLI, routeNpm } from '../glue/npm-route.ts';

/** The names a child finds npm by, for the host's command executor. */
export function npmNodePrograms(image: boolean): Readonly<Record<string, string>> {
  return image ? { npm: NPM_CLI, npx: NPX_CLI } : { npm: NPM_CLI };
}

/** Sync RPC to the owner: mount the npm image if it is not. */
export const NPM_MOUNT = 'npm.mount';

export interface NpmMountReply {
  /** What the original npm's registry is; `null`: none is connected. */
  readonly registry: string | null;
}

export interface NpmProcessHost {
  /** Mounts the npm image, once per project; absent without one. */
  readonly mount?: () => NpmMountReply;
}

/** An npm entry's exit code when rifty answers it; `undefined`: node runs the entry. */
export async function enterNpm(
  entry: string,
  proc: NodeJS.Process,
  host: NpmProcessHost,
): Promise<number | undefined> {
  if (!entry.startsWith(`${NPM_ROOT}/`)) return undefined;
  const args = proc.argv.slice(2);
  const route = entry === NPM_CLI ? routeNpm(args) : ({ by: 'original' } as const);
  const { mount } = host;
  try {
    if (route.by === 'refusal') throw npmRefusal(route.command, route.instead);
    if (route.by === 'original' && mount !== undefined) {
      for (const [name, value] of Object.entries(npmImageEnv(mount().registry)))
        proc.env[name] ??= value;
      return undefined;
    }
    if (entry !== NPM_CLI) throw npmImageMissing('npx');
    const { runNpmHere } = await import('./npm-process-run.ts');
    return await runNpmHere(route.by === 'rifty' ? route.args : args, proc);
  } catch (error) {
    proc.stderr.write(`npm: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** What the original npm is started with beside the caller's env, which wins. */
export function npmImageEnv(registry: string | null): Readonly<Record<string, string>> {
  // `npm init` and `npm version` in a workspace rebuild node_modules, dropping what rifty put there.
  const tree = { npm_config_workspaces_update: 'false' };
  if (registry === null) return { ...tree, npm_config_offline: 'true' };
  // As npm's own default is written: `npm config get registry` prints it.
  return { ...tree, npm_config_registry: registry.endsWith('/') ? registry : `${registry}/` };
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
