import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { type JsonLayout, jsonLayout, serializeWithLayout } from '@riftydev/npm-client';
import { isDirectorySpec } from '@riftydev/npm-client/internal';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import valid from 'semver/functions/valid.js';
import subset from 'semver/ranges/subset.js';
import validRange from 'semver/ranges/valid.js';

/** npm Arborist preserves a requested range when the default save would widen it. */
export function installedSaveRange(
  requested: string,
  version: string | undefined,
  exact = false,
): string {
  const candidate = version === undefined ? '*' : exact ? version : `^${version}`;
  return requested === '*' ||
    valid(requested, true) ||
    !validRange(requested, true) ||
    subset(candidate, requested, { loose: true })
    ? candidate
    : requested;
}

export interface ProjectPackageJson {
  readonly raw: Record<string, unknown>;
  readonly name: string;
  readonly version: string;
  readonly scripts: Record<string, string>;
  readonly dependencies: Record<string, string>;
  readonly devDependencies: Record<string, string>;
  readonly optionalDependencies: Record<string, string>;
  /** Of the file read; npm writes it back the same way. */
  readonly layout?: JsonLayout;
}

/** npm sorts these when it saves, in the lock too. */
export const DEPENDENCY_SECTIONS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
] as const;

const DEFAULT_PROJECT_NAME = 'rifty-project';
const DEFAULT_PROJECT_VERSION = '0.0.0';

/**
 * Parse `name`, `name@range`, `@scope/name`, or `@scope/name@range`. A scope's
 * leading `@` isn't a version separator, so look for the *second* `@`. No range
 * is `*`, as in npm: unlike the `latest` tag it leaves a deprecated release.
 */
export function parseSpec(spec: string): { name: string; range: string } {
  const directUnsupported = unsupportedDependencySpec(spec);
  if (directUnsupported) throwUnsupportedDependencySpec(spec, directUnsupported);
  if (spec.startsWith('@')) {
    const at = spec.indexOf('@', 1);
    if (at < 0) return { name: spec, range: '*' };
    const range = spec.slice(at + 1) || '*';
    const unsupported = unsupportedDependencySpec(range);
    if (unsupported) throwUnsupportedDependencySpec(range, unsupported);
    return { name: spec.slice(0, at), range };
  }
  const at = spec.indexOf('@');
  if (at < 0) return { name: spec, range: '*' };
  const range = spec.slice(at + 1) || '*';
  const unsupported = unsupportedDependencySpec(range);
  if (unsupported) throwUnsupportedDependencySpec(range, unsupported);
  return { name: spec.slice(0, at), range };
}

/** Where a typed directory is: npm reads it from the place it was called. */
export const typedDirectory = (spec: string, calledFrom: string): string => {
  const path = spec.replace(/^file:/, '');
  return path.startsWith('/') ? joinPath('/', path) : joinPath(calledFrom, path);
};

/** `[name@]<directory>`: named by its package.json, saved by its path from the project. */
export async function parseDirectory(
  vfs: Vfs,
  spec: string,
  { cwd, calledFrom }: { readonly cwd: string; readonly calledFrom: string },
): Promise<{ name: string; range: string } | null> {
  const at = spec.indexOf('@', 1);
  const isNamed = at > 0 && isDirectorySpec(spec.slice(at + 1));
  if (!isNamed && !isDirectorySpec(spec)) return null;
  const directory = typedDirectory(isNamed ? spec.slice(at + 1) : spec, calledFrom);
  const name = isNamed ? spec.slice(0, at) : (await readPackageJson(vfs, directory)).raw.name;
  if (typeof name !== 'string') throw new Error(`no package with a name in ${directory}`);
  return { name, range: `file:${pathBetween(cwd, directory)}` };
}

function pathBetween(from: string, to: string): string {
  const [a, b] = [from, to].map((path) => path.split('/').filter(Boolean)) as [string[], string[]];
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  return [...a.slice(same).map(() => '..'), ...b.slice(same)].join('/');
}

function unsupportedDependencySpec(range: string): string | null {
  const trimmed = range.trim();
  if (trimmed === '.' || trimmed === '..') return 'file';
  if (/^(?:\.{0,2}\/|\/)/.test(trimmed)) return 'file';
  if (/^(file|link):/.test(trimmed)) return 'file';
  if (trimmed.startsWith('workspace:')) return 'workspace';
  if (/^(git\+|git:|github:|gitlab:|bitbucket:)/.test(trimmed) || /\.git(?:#|$)/.test(trimmed)) {
    return 'git';
  }
  if (/^https?:/.test(trimmed)) return 'http-tarball';
  if (trimmed.startsWith('npm:')) return 'npm-alias';
  if (isGithubShorthand(trimmed)) return 'git';
  return null;
}

function isGithubShorthand(spec: string): boolean {
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:[#@].+)?$/.test(spec);
}

function throwUnsupportedDependencySpec(spec: string, feature: string): never {
  throw new NotImplementedError(
    `npm-client.dependency-spec.${feature}`,
    // A word of its own: so npm's `redactLog` knows an address.
    `dependency ${spec} is outside registry semver/tag installs`,
  );
}

export async function readPackageJson(vfs: Vfs, cwd: string): Promise<ProjectPackageJson> {
  const path = `${cwd}/package.json`;
  if (!(await vfs.exists(path))) {
    return {
      // npm writes the dependencies alone.
      raw: {},
      name: DEFAULT_PROJECT_NAME,
      version: DEFAULT_PROJECT_VERSION,
      scripts: {},
      dependencies: {},
      devDependencies: {},
      optionalDependencies: {},
    };
  }
  const text = await vfs.readFileText(path);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`npm: package.json at ${path} is not valid JSON: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`npm: package.json at ${path} must be an object`);
  }
  const raw = parsed as Record<string, unknown>;
  const dependencies = readPackageJsonStringMap(raw, 'dependencies');
  const scripts = readPackageJsonScripts(raw);
  const devDependencies = readPackageJsonStringMap(raw, 'devDependencies');
  const optionalDependencies = readPackageJsonStringMap(raw, 'optionalDependencies');
  return {
    raw,
    name: typeof raw.name === 'string' ? raw.name : DEFAULT_PROJECT_NAME,
    version: typeof raw.version === 'string' ? raw.version : DEFAULT_PROJECT_VERSION,
    scripts,
    dependencies,
    devDependencies,
    optionalDependencies,
    layout: jsonLayout(text),
  };
}

function readPackageJsonStringMap(
  raw: Record<string, unknown>,
  field: string,
): Record<string, string> {
  const value = raw[field];
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    // TODO(backlog: npm-client/tar-symlink-and-nonregistry-dep-tracking)
    throw new NotImplementedError(`npm-client.package-json.${field}`);
  }
  const out: Record<string, string> = {};
  for (const [name, range] of Object.entries(value)) {
    if (typeof range !== 'string') {
      // TODO(backlog: npm-client/tar-symlink-and-nonregistry-dep-tracking)
      throw new NotImplementedError(`npm-client.package-json.${field}`);
    }
    out[name] = range;
  }
  return out;
}

export function readPackageJsonScripts(raw: Record<string, unknown>): Record<string, string> {
  return raw.scripts && typeof raw.scripts === 'object' && !Array.isArray(raw.scripts)
    ? Object.fromEntries(
        Object.entries(raw.scripts).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    : {};
}

export async function writePackageJson(
  vfs: Vfs,
  cwd: string,
  pkg: ProjectPackageJson,
): Promise<void> {
  const path = `${cwd}/package.json`;
  // Stable formatting: re-installs with an unchanged dep set produce
  // byte-identical output, so the shell's diff-before-write keeps mtimes stable.
  await vfs.writeFile(path, serializeProjectPackageJson(pkg));
}

type PackageMaps = Pick<
  ProjectPackageJson,
  'dependencies' | 'devDependencies' | 'optionalDependencies'
>;

/** `pkg` with the ranges npm saves for the packages asked for. */
export function withAdditions(
  pkg: ProjectPackageJson,
  additions: readonly { readonly name: string; readonly section: keyof PackageMaps }[],
  saved: PackageMaps,
): ProjectPackageJson {
  const raw = { ...pkg.raw };
  for (const { name, section } of additions)
    raw[section] = { ...(raw[section] as object | undefined), [name]: saved[section][name] };
  return { ...pkg, raw };
}

type Json = Readonly<Record<string, unknown>>;
const isMap = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `edited` with what is still as the failed install wrote it (`ours`) back as it was `before`. */
export function withoutOurChanges(edited: Json, ours: Json, before: Json): Json {
  const result: Record<string, unknown> = { ...edited };
  for (const key of new Set([...Object.keys(ours), ...Object.keys(before)])) {
    const [now, our, was] = [edited[key], ours[key], before[key]];
    if (JSON.stringify(now) === JSON.stringify(our)) {
      if (was === undefined) delete result[key];
      else result[key] = was;
    } else if (isMap(now) && isMap(our))
      result[key] = withoutOurChanges(now, our, isMap(was) ? was : {});
  }
  return result;
}

export function sortedDependencies(section: object): Record<string, string> {
  return Object.fromEntries(Object.entries(section).sort(([a], [b]) => a.localeCompare(b, 'en')));
}

export function serializeProjectPackageJson(pkg: ProjectPackageJson): string {
  const raw = { ...pkg.raw };
  for (const field of DEPENDENCY_SECTIONS)
    if (raw[field]) raw[field] = sortedDependencies(raw[field]);
  return serializeWithLayout(raw, pkg.layout ?? { indent: '  ', newline: '\n' });
}
