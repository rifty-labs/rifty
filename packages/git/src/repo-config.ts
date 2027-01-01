/** `.git/config` of a repository, read and written by git's grammar ({@link configValue}). */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { type ConfigSource, withIncludes } from './config-includes.ts';
import {
  configBoolean,
  configValue,
  configValues,
  configWith,
  configWithout,
  fileEntries,
  integer,
  joinedConfig,
  keyName,
  linkEntries,
  sectionOf,
} from './config-text.ts';
import { RemoteError, SeveralValuesError } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { isRef } from './ref-name.ts';
import type { RemoteEntry } from './types.ts';

export async function gitdirOf(fs: GitFs, dir: string): Promise<string> {
  const dotgit = joinPath(dir, '.git');
  // The adapter resolves relative gitdir pointers against the physical worktree.
  return (await fs.promises.stat(dotgit)).isFile()
    ? String(await fs.promises.readFile(dotgit, 'utf8')).slice('gitdir: '.length)
    : dotgit;
}

export async function configFile(fs: GitFs, dir: string, name = 'config') {
  const path = joinPath(await gitdirOf(fs, dir), name);
  const bytes = await fs.promises.readFile(path).catch(absentOnProbe);
  if (bytes === false) return { path, text: '', exists: false };
  return { path, text: configOf(bytes as Uint8Array), exists: true };
}

/** For {@link writeConfig}, which gives every byte back: one of a line not in UTF-8 is U+DC00 + it. */
function configOf(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let text = '';
  for (let start = 0, end = 0; start < bytes.length; start = end) {
    end = bytes.indexOf(0x0a, start) + 1 || bytes.length;
    const line = bytes.subarray(start, end);
    try {
      text += utf8.decode(line);
    } catch {
      for (const byte of line) text += String.fromCharCode(byte < 0x80 ? byte : 0xdc00 + byte);
    }
  }
  return text;
}

/** Restore any bytes outside UTF-8, both in the file and on stdout. */
export function configOutput(text: string): string | Uint8Array {
  // With `u` only a surrogate alone matches, no half of a character.
  const parts = text.split(/([\uDC80-\uDCFF])/u);
  if (parts.length === 1) return text;
  const bytes = parts.flatMap((part, i) =>
    i % 2 ? [part.charCodeAt(0) - 0xdc00] : [...new TextEncoder().encode(part)],
  );
  return new Uint8Array(bytes);
}

export async function writeConfig(fs: GitFs, path: string, text: string): Promise<void> {
  await fs.promises.writeFile(path, configOutput(text));
}

/**
 * The files of the repository, in git's order: `config.worktree` after `.git/config` where
 * `.git/config` alone turns on `extensions.worktreeConfig`, which git goes by only beside a
 * `core.repositoryformatversion` that is not -1; with `included`, each with the files it
 * includes in place. None without a repository.
 */
async function repoFiles(fs: GitFs, dir: string, included = true): Promise<ConfigSource[]> {
  const local = await configFile(fs, dir).catch(absentOnProbe);
  if (!local || !local.exists) return [];
  const files = [{ text: local.text, file: '.git/config', path: local.path }];
  const asked = configValues(local.text, 'extensions.worktreeConfig', 'true');
  const bad = asked.find((value) => configBoolean(value) === undefined);
  if (bad !== undefined)
    throw new Error(`bad boolean config value '${bad}' for 'extensions.worktreeconfig'`);
  const version = configValue(local.text, 'core.repositoryformatversion') ?? '-1';
  if (!included) return files;
  const more =
    configBoolean(asked.at(-1) ?? 'false') && integer(version) !== -1
      ? await configFile(fs, dir, 'config.worktree')
      : undefined;
  if (more?.exists) files.push({ text: more.text, file: '.git/config.worktree', path: more.path });
  const load = async (path: string) => configOf((await fs.promises.readFile(path)) as Uint8Array);
  const gitdir = local.path.slice(0, -'/config'.length);
  return withIncludes(fs, dir, gitdir, files, load);
}

/** The fs with each file as the disk has it: settings are in no other form. */
const plainFs = (fs: GitFs): GitFs => (fs.unshown ? plainFs(fs.unshown) : fs);

/** In file order. An explicit --local excludes even settings inherited from a hook. */
export async function listConfig(given: GitFs, dir: string, scope: 'local' | 'command' | 'all') {
  const fs = plainFs(given);
  const entries = (text: string, file: string, origin = `file:${file}`) =>
    fileEntries(text, file).map((entry) => ({
      key: entry.section ? `${sectionOf(entry)}.${entry.name}` : entry.name,
      value: entry.value,
      origin,
    }));
  // git's --local reads no file .git/config includes.
  const files = scope === 'command' ? [] : await repoFiles(fs, dir, scope !== 'local');
  if (scope === 'local') return files[0] && entries(files[0].text, files[0].file);
  const command = entries(fs.commandConfig ?? '', '.git/config', 'command line:');
  return files.flatMap(({ text, file }) => entries(text, file)).concat(command);
}

/** Every layer git reads, `-c` last. Without a repository only `-c`. */
export async function configText(given: GitFs, dir: string): Promise<string> {
  // The shown config has `-c` in it already: `config.worktree` would come after.
  const fs = plainFs(given);
  const files = (await repoFiles(fs, dir)).map(({ text, file }) => [text, file] as const);
  return joinedConfig([...files, [fs.commandConfig ?? '']]);
}

export async function getSetting(
  fs: GitFs,
  dir: string,
  key: string,
  bare?: string,
): Promise<string | undefined> {
  return configValue(await configText(fs, dir), key, bare);
}

/** As git reads a boolean: a key without `=` is `true`. */
export const getSwitch = (fs: GitFs, dir: string, key: string): Promise<string | undefined> =>
  getSetting(fs, dir, key, 'true');

/** Off: a file of the target's text stands for a link. */
export const tracksLinks = async (fs: GitFs, dir: string) =>
  configBoolean((await getSwitch(fs, dir, 'core.symlinks')) ?? 'true') !== false;

export const tracksFileMode = async (fs: GitFs, dir: string) =>
  configBoolean((await getSwitch(fs, dir, 'core.filemode')) ?? 'true') !== false;

/** All values of a key, in order. */
export const getSettings = async (fs: GitFs, dir: string, key: string): Promise<string[]> =>
  configValues(await configText(fs, dir), key);

/** Reads the config; the result writes the settings at once. */
export async function setSettings(
  fs: GitFs,
  dir: string,
  settings: readonly (readonly [key: string, value: string])[],
): Promise<() => Promise<void>> {
  const { path, text } = await configFile(fs, dir);
  const next = settings.reduce((config, [key, value]) => configWith(config, key, value), text);
  return () => writeConfig(fs, path, next);
}

export async function setSetting(
  fs: GitFs,
  dir: string,
  key: string,
  value: string,
): Promise<void> {
  await (await setSettings(fs, dir, [[key, value]]))();
}

/** `git config [--add] <key> <value>`. */
export async function writeSetting(
  fs: GitFs,
  dir: string,
  key: string,
  value: string,
  add = false,
): Promise<void> {
  const { path, text } = await configFile(fs, dir);
  if (!add && configValues(text, key).length > 1) throw new SeveralValuesError(key, keyName(key));
  await writeConfig(fs, path, configWith(text, key, value, add));
}

/** Of several urls the first, from which git fetches; an empty one takes back those before it. */
export async function listRemotes(fs: GitFs, dir: string): Promise<RemoteEntry[]> {
  const urls = new Map<string, string>();
  for (const { section, subsection, name, value } of linkEntries(await configText(fs, dir))) {
    if (section !== 'remote' || subsection === undefined) continue;
    const known = urls.get(subsection) ?? '';
    urls.set(subsection, name === 'url' && (known === '' || value === '') ? (value ?? '') : known);
  }
  return [...urls.keys()].sort().map((remote) => ({ remote, url: urls.get(remote) ?? '' }));
}

export const fetchOf = (remote: string): string => `+refs/heads/*:refs/remotes/${remote}/*`;

/** isomorphic-git takes the header `[remote "origin.fetch"]` for a fetch line of `origin`. */
export function assertFetchable(remotes: readonly string[]): void {
  const name = remotes.find((remote) => remotes.includes(`${remote}.fetch`));
  if (name) throw new NotImplementedError('git.remote.name', `'${name}.fetch' beside '${name}'`);
}

export async function addRemote(
  fs: GitFs,
  dir: string,
  remote: string,
  url: string,
): Promise<void> {
  if (!isRef(`x/${remote}/x`)) throw new Error(`'${remote}' is not a valid remote name`);
  const names = (await listRemotes(fs, dir)).map((entry) => entry.remote);
  if (names.includes(remote)) throw new RemoteError(`remote ${remote} already exists.`, 3);
  assertFetchable([...names, remote]);
  const { path, text } = await configFile(fs, dir);
  const added = configWith(text, `remote.${remote}.url`, url);
  await writeConfig(fs, path, configWith(added, `remote.${remote}.fetch`, fetchOf(remote)));
}

export async function removeRemote(fs: GitFs, dir: string, remote: string): Promise<void> {
  if (!(await listRemotes(fs, dir)).some((entry) => entry.remote === remote)) {
    throw new RemoteError(`No such remote: '${remote}'`, 2);
  }
  const { path, text } = await configFile(fs, dir);
  const without = configWithout(text, `remote.${remote}`);
  if (without === text) {
    throw new RemoteError(`Could not remove config section 'remote.${remote}'`, 1);
  }
  await writeConfig(fs, path, without);
}
