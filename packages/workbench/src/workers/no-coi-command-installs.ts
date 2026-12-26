/** `npm install`, `ci` and `uninstall` of one no-COI project command, typed or started by a program. */
import type { NpmContext } from '../glue/npm-config.ts';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';
import { type NpmInstallCommand, createNpmScriptShellCommand } from '../glue/npm-scripts.ts';
import type { ParsedNpmInstallRequest } from '../glue/npm-shell-command.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { type NoCoiInstallTurns, createNoCoiInstallTurns } from './no-coi-install-turns.ts';
import { createNpmInstalls } from './npm-install-route.ts';

/** One install by npm's command line. */
export interface NoCoiCommandInstall {
  readonly request: ParsedNpmInstallRequest;
  readonly context: NpmContext;
  readonly turns: NoCoiInstallTurns;
  readonly runPackageScript: PackageScriptStarter['run'];
}

export type NoCoiCommandInstalls = ReturnType<typeof createNoCoiCommandInstalls>;

export function createNoCoiCommandInstalls(
  /** Throws when the sandbox was composed without installs. */
  assertInstalls: () => void,
  registryUrl: string | undefined,
  installManifest: (
    input: { readonly cwd: string; readonly registryUrl: string },
    npm: NoCoiCommandInstall,
  ) => Promise<unknown>,
  /** For a program's install: what runs programs has it. */
  runScriptChild: PackageScriptStarter['run'],
) {
  // Programs start them side by side.
  const turns = createNoCoiInstallTurns();
  const install = async (
    args: readonly string[],
    context: NpmContext,
    command: NpmInstallCommand,
    runPackageScript: PackageScriptStarter['run'],
  ): Promise<number> => {
    assertInstalls();
    const [{ parseNpmInstallRequest }, { reportAsNpm }] = await Promise.all([
      import('../glue/npm-shell-command.ts'),
      import('../glue/npm-install-scripts.ts'),
    ]);
    const parsed = parseNpmInstallRequest(args, command);
    if (parsed.status === 'rejected') {
      context.stderr.write(parsed.message);
      return 1;
    }
    if (registryUrl === undefined)
      throw Object.assign(
        new Error(
          'No registry is connected to this sandbox; configure toolchain.registryUrl to run npm install',
        ),
        { name: 'SandboxRegistryMissingError' },
      );
    // A stopped one holds its turn until it has unwound.
    try {
      const { signal } = context;
      let waits = true;
      const turn = turns.take(context, () => {
        signal?.throwIfAborted();
        waits = false;
        return installManifest(
          { cwd: context.cwd, registryUrl },
          { request: parsed.request, context, turns, runPackageScript },
        );
      });
      // One that has not begun has nothing to unwind.
      await new Promise((resolve, reject) => {
        turn.then(resolve, reject);
        signal?.addEventListener('abort', () => waits && reject(signal.reason), { once: true });
      });
      return 0;
    } catch (error) {
      const exit = reportAsNpm(error, context);
      if (exit === undefined) throw error;
      return exit;
    }
  };
  /** Those a program started (npm-install-route.ts). */
  const programs = createNpmInstalls(async ({ args, cwd, env }, write, signal) => {
    const npm = createNpmScriptShellCommand(
      { vfs: new SyncMirrorVfs(), relayed: true },
      (specs, context, command) => install(specs, context, command, runScriptChild),
    );
    const stdout = { write: (text: string) => write(1, text) };
    const stderr = { write: (text: string) => write(2, text) };
    // The program's npm has found the directory: only `--prefix` keeps it from another search.
    const exit = await npm(['--prefix', cwd, ...args], {
      ...{ cwd, env: { ...env }, stdout, stderr },
      signal,
    });
    return typeof exit === 'number' ? exit : (exit.code ?? 1);
  });
  return { install, programs };
}
