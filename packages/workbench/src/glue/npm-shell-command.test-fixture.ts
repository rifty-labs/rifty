import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/internal';
import type { CommandContext } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import {
  type PackageAcquisitionAuthorityOptions,
  createPackageAcquisitionAuthority,
} from '../workers/package-acquisition-authority.ts';
import type { TerminalInstallCommand } from '../workers/package-acquisition-types.ts';
import {
  type InstallStampAuthority,
  createInstallStampAuthority,
} from './install-stamp-authority.ts';
import { readNpm } from './npm-scripts.ts';
import {
  type NpmShellCommandDeps,
  executeNpmInstallOperation,
  parseNpmInstallRequest,
} from './npm-shell-command.ts';

const nowhere = { write: (_chunk: string | Uint8Array): void => {} };

/** `npm install <words>` in `cwd`, read and parsed as the command does it. */
export async function readInstall(
  vfs: Vfs,
  cwd: string,
  words: readonly string[] = [],
  given: Partial<CommandContext> = {},
) {
  const shell = { env: {}, stdout: nowhere, stderr: nowhere, ...given, cwd };
  const { ctx, words: read } = await readNpm({ vfs }, ['install', ...words], shell);
  const parsed = parseNpmInstallRequest([...read.flags, ...read.operands], 'install');
  if (parsed.status !== 'ready') throw new Error(parsed.message);
  return { request: parsed.request, context: ctx };
}

function terminalInstall({ argv, command, context }: TerminalInstallCommand) {
  const parsed = parseNpmInstallRequest(argv, command);
  if (parsed.status === 'rejected') throw new Error(parsed.message.trimEnd());
  if (!context) throw new Error('terminal package acquisition requires its shell context');
  return { request: parsed.request, context };
}

type TestNpmShellCommandDeps = Omit<NpmShellCommandDeps, 'packageAcquisitionAuthority'>;

/** Focused unit owner. Production must inject its lifetime package authority. */
export function createTestNpmPackageAcquisitionAuthority(
  deps: TestNpmShellCommandDeps,
  options: Readonly<{
    stamps?: InstallStampAuthority;
    resolveTreeGuards?: PackageAcquisitionAuthorityOptions['resolveTreeGuards'];
    reset?: () => Promise<void>;
  }> = {},
) {
  const authority = createPackageAcquisitionAuthority({
    stamps: options.stamps ?? createInstallStampAuthority({ vfs: deps.vfs }),
    ...(deps.flush ? { stampTransition: { flush: deps.flush } } : {}),
    ...(options.resolveTreeGuards === undefined
      ? {}
      : { resolveTreeGuards: options.resolveTreeGuards }),
    adapter: {
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'not configured' }),
      install: async (request, execution) => {
        const terminal = request.type === 'terminal-install' ? request : undefined;
        const { request: parsed, context } =
          terminal === undefined
            ? await readInstall(deps.vfs, request.project.root)
            : terminalInstall(terminal);
        const installed = await executeNpmInstallOperation(parsed, context, deps, execution);
        if ('status' in installed) return installed;
        return {
          ...installed,
          shadowPlan: planShadowSubstitutionsFromLockfile(installed.result.lockfile),
        };
      },
      reset:
        options.reset ??
        (async () => {
          throw new Error('test npm package reset is not configured');
        }),
      switchProject: async () => {
        throw new Error('test npm project switch is not configured');
      },
    },
  });
  return authority;
}
