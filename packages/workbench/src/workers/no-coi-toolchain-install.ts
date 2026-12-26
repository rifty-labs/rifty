import { type InstallResult, install } from '@riftydev/npm-client';
import { shadowSubstitutionPlanForInstallResult } from '@riftydev/npm-client/internal';
import { RIFTY_LOGIN_ENV, type ToolchainInstallRequest } from '@riftydev/runtime-js/internal';
import type { PackageRuntimeBinding as WorkbenchRuntimeBinding } from '@riftydev/shadow-registry/runtime';
import type { Vfs } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';
import type { NpmContext } from '../glue/npm-config.ts';
import type { PackageScriptStarter } from '../glue/npm-install-scripts.ts';
import type { ParsedNpmInstallRequest } from '../glue/npm-shell-command.ts';
import { createProxiedRegistryClient } from '../glue/registry-fetch.ts';
import { finalizePackageInstallFiles } from './package-install-finalizer.ts';

/** The warning of an install whose script changed `package.json`: the module the project command loaded. */
export const notKeptReport = () => import('../glue/npm-shell-command.ts');

/** First-use package acquisition and activation; worker owns admission and snapshots. */
export async function installToolchainPackages(
  input: ToolchainInstallRequest,
  vfs: Vfs,
  npm?: {
    readonly request: ParsedNpmInstallRequest;
    readonly context: NpmContext;
    readonly packageScripts?: PackageScriptStarter;
    readonly keptTree?: boolean;
  },
): Promise<{
  readonly bindings: readonly WorkbenchRuntimeBinding[];
  readonly packages: number;
  readonly packageJsonText?: string;
}> {
  // Tarball URLs in packuments and locks name the upstream host: route them through the configured registry, as the COI install does.
  const registry = createProxiedRegistryClient({ proxyPrefix: input.registryUrl });
  let result: InstallResult;
  let packageJsonText: string | undefined;
  if (npm === undefined) {
    const { projectRegistry } = await import('../glue/npm-registries.ts');
    const { npmSettings, validateSettings } = await import('../glue/npm-config.ts');
    const { cwd } = input;
    const settings = await npmSettings(vfs, { cwd, env: RIFTY_LOGIN_ENV });
    validateSettings(settings);
    const project = projectRegistry(settings, registry);
    result = await install({ vfs, cwd, registry: project.registry, runtimeTier: 'no-coi' });
  } else {
    // The project command that parsed the request loaded this module: no request here.
    const { executeNpmInstallOperation } = await import('../glue/npm-shell-command.ts');
    const installed = await executeNpmInstallOperation(npm.request, npm.context, {
      vfs,
      registry,
      runtimeTier: 'no-coi',
      ...(npm.packageScripts === undefined ? {} : { packageScripts: npm.packageScripts }),
      ...(npm.keptTree ? { keptTree: true } : {}),
    });
    if ('status' in installed || installed.packageJsonText === null)
      throw new Error('Toolchain installation requires a project package.json');
    result = installed.result;
    packageJsonText = installed.packageJsonText;
  }
  await finalizePackageInstallFiles({ root: input.cwd });
  const bindings: readonly WorkbenchRuntimeBinding[] = Object.freeze(
    shadowSubstitutionPlanForInstallResult(result).bindings.map((binding) =>
      Object.freeze({
        adapterId: binding.adapterId,
        packagePath: normalizePath(`${input.cwd}/${binding.packagePath}`),
      }),
    ),
  );
  return {
    bindings,
    packages: result.packages.length,
    ...(packageJsonText === undefined ? {} : { packageJsonText }),
  };
}
