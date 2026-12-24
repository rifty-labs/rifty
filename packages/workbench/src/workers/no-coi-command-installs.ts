/** `npm install` and `uninstall` of one no-COI project command, typed or started by a program. */
import type { CommandContext } from '@riftydev/shell';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';
import type { NpmInstallCommand } from '../glue/npm-scripts.ts';
import type { ParsedNpmInstallRequest } from '../glue/npm-shell-command.ts';
import { type NoCoiInstallTurns, createNoCoiInstallTurns } from './no-coi-install-turns.ts';
import { createNpmInstalls } from './npm-install-route.ts';

/** One install by npm's command line. */
export interface NoCoiCommandInstall {
  readonly request: ParsedNpmInstallRequest;
  readonly context: CommandContext;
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
) {
  // Programs start them side by side.
  const turns = createNoCoiInstallTurns();
  const install = async (
    args: readonly string[],
    context: CommandContext,
    command: NpmInstallCommand,
    runPackageScript: PackageScriptStarter['run'],
  ): Promise<number> => {
    assertInstalls();
    const [{ parseNpmInstallRequest }, { reportFailedScript }] = await Promise.all([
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
      const exit = reportFailedScript(error, context);
      if (exit === undefined) throw error;
      return exit;
    }
  };
  /** Those a program started (npm-install-route.ts). */
  const programs = createNpmInstalls(({ args, cwd, env }, write, signal) => {
    const [command, ...specs] = args as [NpmInstallCommand, ...string[]];
    const stdout = { write: (text: string) => write(1, text) };
    const stderr = { write: (text: string) => write(2, text) };
    const context = { cwd, env: { ...env }, stdout, stderr, signal };
    return install(specs, context, command, async (line, at) => {
      const { runScriptChild } = await import('./npm-script-child.ts');
      return runScriptChild(line, at);
    });
  });
  return { install, programs };
}
