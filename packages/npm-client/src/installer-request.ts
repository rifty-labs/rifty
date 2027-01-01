/**
 * Install-request normalization + validation (extracted from installer.ts,
 * move-only): overload argument normalization, root package.json reading,
 * override merging, registry-spec/lifecycle gates. Pure input validation, no
 * install state.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import type { InstallOptions } from './installer.ts';
import { parseNpmAlias } from './npm-alias.ts';
import { type OverrideMap, hasNested, withoutNested } from './overrides.ts';

export interface NormalizedInstallRequest {
  readonly dependencies: Record<string, string>;
  readonly optionalDependencies: Record<string, string>;
  /** package.json, or what it would be: the caller may have named the dependencies itself. */
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly opts: InstallOptions;
}

export async function normalizeInstallArgs(
  rootNameOrOpts: string | InstallOptions,
  rootVersion: string | undefined,
  dependenciesOrOpts: Record<string, string> | InstallOptions | undefined,
  maybeOpts: InstallOptions | undefined,
): Promise<NormalizedInstallRequest> {
  let rootName: string | undefined;
  let normalizedRootVersion: string | undefined;
  let dependencies: Record<string, string> | undefined;
  let optionalDependencies: Record<string, string> = {};
  let content: Readonly<Record<string, unknown>> | undefined;
  let opts: InstallOptions | undefined;
  let shouldReadPackageJson = false;

  if (isInstallOptions(rootNameOrOpts)) {
    opts = rootNameOrOpts;
    shouldReadPackageJson = true;
  } else {
    rootName = rootNameOrOpts;
    normalizedRootVersion = rootVersion;
    if (isInstallOptions(dependenciesOrOpts)) {
      opts = dependenciesOrOpts;
      shouldReadPackageJson = true;
    } else {
      dependencies = dependenciesOrOpts;
      opts = maybeOpts;
    }
  }

  if (!opts) throw new TypeError('install() missing InstallOptions');
  if (opts.registry === undefined && opts.resolverUrl !== undefined)
    throw new TypeError('Eddy acquisition requires a registry');
  if (opts.frozenLockfile) {
    const { updateNames: _updated, uninstall: _removed, ...ci } = opts;
    opts = ci;
  }

  if (shouldReadPackageJson) {
    const manifest = await readRootPackageJson(
      opts.vfs,
      opts.cwd,
      !refusesScripts(opts) || opts.uninstall !== undefined,
    );
    rootName = rootName ?? manifest.name ?? 'root';
    normalizedRootVersion = normalizedRootVersion ?? manifest.version ?? '0.0.0';
    content = manifest.content;
    ({ dependencies, optionalDependencies } = selectRootDependencyEdges(manifest));
    opts = {
      ...opts,
      overrides: mergeOverrides(manifest.overrides, opts.overrides),
    };
  }

  dependencies ??= {};
  rootName ??= 'root';
  normalizedRootVersion ??= '0.0.0';
  assertRegistryDependencySpecs(dependencies, optionalDependencies);
  assertRegistryOverrideTargets(opts.overrides);
  return {
    dependencies,
    optionalDependencies,
    manifest: content ?? { name: rootName, version: normalizedRootVersion, dependencies },
    opts,
  };
}

/** npm's root edge precedence: dev, optional, prod. Shared with Eddy prefetch. */
export function selectRootDependencyEdges(maps: {
  readonly dependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly optionalDependencies: Readonly<Record<string, string>>;
}): {
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
} {
  const dependencies = { ...maps.dependencies, ...maps.devDependencies };
  const optionalDependencies = { ...maps.optionalDependencies };
  for (const name of Object.keys(optionalDependencies)) {
    if (Object.hasOwn(maps.devDependencies, name)) delete optionalDependencies[name];
    else delete dependencies[name];
  }
  return { dependencies, optionalDependencies };
}

function isInstallOptions(value: unknown): value is InstallOptions {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<InstallOptions>;
  return typeof candidate.vfs?.readFileText === 'function' && typeof candidate.cwd === 'string';
}

interface RootPackageJson {
  readonly content: Readonly<Record<string, unknown>>;
  readonly name?: string;
  readonly version?: string;
  readonly dependencies: Record<string, string>;
  readonly devDependencies: Record<string, string>;
  readonly optionalDependencies: Record<string, string>;
  readonly overrides: OverrideMap;
}

async function readRootPackageJson(
  vfs: Vfs,
  cwd: string,
  ignoreScripts: boolean,
): Promise<RootPackageJson> {
  const text = await vfs.readFileText(joinPath(cwd, 'package.json'));
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`package.json at ${joinPath(cwd, 'package.json')} must be a JSON object`);
  }
  const raw = parsed as Record<string, unknown>;
  if (!ignoreScripts) assertNoLifecycleScripts(readStringRecord(raw, 'scripts'), 'the project');
  return {
    content: raw,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    version: typeof raw.version === 'string' ? raw.version : undefined,
    dependencies: readStringRecord(raw, 'dependencies'),
    devDependencies: readStringRecord(raw, 'devDependencies'),
    optionalDependencies: readStringRecord(raw, 'optionalDependencies'),
    overrides: readStringRecord({ overrides: withoutNested(raw.overrides) }, 'overrides'),
  };
}

function readStringRecord(source: Record<string, unknown>, field: string): Record<string, string> {
  const value = source[field];
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`package.json#${field} must be an object of string values`);
  }
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(value as Record<string, unknown>)) {
    if (typeof range !== 'string') {
      // TODO(backlog: npm-client/tar-symlink-and-nonregistry-dep-tracking)
      throw new NotImplementedError(
        `npm-client.package-json.${field}`,
        'nested/non-string entries',
      );
    }
    out[name] = range;
  }
  return out;
}

function mergeOverrides(
  fromPackageJson: OverrideMap,
  fromOptions: OverrideMap | undefined,
): OverrideMap | undefined {
  const merged = { ...fromPackageJson, ...(fromOptions ?? {}) };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function assertRegistryDependencySpecs(
  dependencies: Record<string, string>,
  optionalDependencies: Record<string, string>,
): void {
  for (const [name, range] of Object.entries({ ...dependencies, ...optionalDependencies })) {
    const feature = unsupportedDependencyName(name) ?? unsupportedDependencySpec(range);
    if (feature) {
      // TODO(backlog: npm-client/tar-symlink-and-nonregistry-dep-tracking)
      throw new NotImplementedError(
        `npm-client.dependency-spec.${feature}`,
        `${name}@${range} is outside registry semver/tag installs`,
      );
    }
  }
}

function assertRegistryOverrideTargets(overrides: OverrideMap | undefined): void {
  if (!overrides) return;
  for (const [name, target] of Object.entries(overrides)) {
    const feature = unsupportedOverrideTargetSpec(target);
    if (!feature) continue;
    // TODO(backlog: npm-client/tar-symlink-and-nonregistry-dep-tracking)
    throw new NotImplementedError(
      `npm-client.dependency-spec.${feature}`,
      `override ${name} -> ${target} is outside registry semver/tag installs`,
    );
  }
}

/** npm links it: a directory by its path. An archive there is unpacked. */
export const isDirectorySpec = (range: string): boolean =>
  /^(?:file:|~?\/|\.{1,2}(?:\/|$))/.test(range.trim()) &&
  !/\.(?:tgz|tar\.gz|tar)$/i.test(range.trim());

/** The request of an install Eddy can answer: it sees no directory, a member's either, and is told no
 * nested rule. */
export const isForEddy = ({
  manifest,
  dependencies,
  optionalDependencies,
  opts,
}: NormalizedInstallRequest): boolean =>
  !manifest.workspaces &&
  !hasNested(manifest) &&
  !Object.values({ ...dependencies, ...optionalDependencies, ...opts.overrides }).some(
    isDirectorySpec,
  );

function unsupportedDependencySpec(range: string): string | null {
  const spec = range.trim();
  if (isDirectorySpec(spec)) return null;
  if (/^(?:file:|link:|~?\/|\.{1,2}\/)/.test(spec)) return 'file';
  if (spec.startsWith('workspace:')) return 'workspace';
  if (/^(git\+|git:|github:|gitlab:|bitbucket:)/.test(spec) || /\.git(?:#|$)/.test(spec)) {
    return 'git';
  }
  if (/^https?:/.test(spec)) return 'http-tarball';
  const alias = parseNpmAlias(spec);
  if (alias) return unsupportedDependencySpec(alias.range);
  if (isGithubShorthand(spec)) return 'git';
  return null;
}

function unsupportedDependencyName(name: string): string | null {
  return name.includes('/') && !name.startsWith('@') ? 'git' : null;
}

function isGithubShorthand(spec: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:[#@].+)?$/.test(spec);
}

function unsupportedOverrideTargetSpec(target: string): string | null {
  if (target.startsWith('$')) return null; // of the project's own dependency, looked at itself
  const raw = target.trim();
  const withoutAlias = /^npm:/i.test(raw) ? raw.slice(4) : raw;
  const direct = unsupportedDependencySpec(withoutAlias);
  if (direct) return direct;
  const at = withoutAlias.lastIndexOf('@');
  if (at <= 0) return null;
  return unsupportedDependencySpec(withoutAlias.slice(at + 1));
}

const ROOT_LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare'] as const;
const REGISTRY_TARBALL_LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall'] as const;

/** The first to run. Published tarballs are already prepared: `prepare` is no install script. */
export function installScriptOf(scripts: Record<string, string> | undefined): string | undefined {
  return REGISTRY_TARBALL_LIFECYCLE_SCRIPTS.find((name) => scripts?.[name] !== undefined);
}

function assertNoLifecycleScripts(
  scripts: Record<string, string> | undefined,
  owner: string,
): void {
  if (!scripts) return;
  for (const name of ROOT_LIFECYCLE_SCRIPTS) {
    if (scripts[name] === undefined) continue;
    throw installScriptRefusal(owner, name);
  }
}

/** Nobody runs the scripts, and the caller did not say to leave them. */
export function refusesScripts({ ignoreScripts, scripts }: InstallOptions): boolean {
  return ignoreScripts !== true && scripts === undefined;
}

/** A lock entry says only that the package has one of the three: npm names the group `install`. */
export function installScriptRefusal(owner: string, name = 'install'): NotImplementedError {
  return new NotImplementedError(
    `npm-client.lifecycle.${name}`,
    `${owner} has an install script ("${name}"); --ignore-scripts installs without running it`,
  );
}

export const isInstallScriptRefusal = (error: unknown): error is NotImplementedError =>
  error instanceof NotImplementedError && error.feature.startsWith('npm-client.lifecycle.');

/** npm says nothing of it; here nobody ran its script. */
export const leftOutForScript = (subject: string, refusal: Error): string =>
  `${subject} is left out: ${refusal.message}; npm install in the terminal runs the script and keeps the package if it succeeds`;
