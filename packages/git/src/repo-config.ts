/** Git settings in precedence order. A write changes only the selected file. */
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import {
  type ConfigEntry,
  configBoolean,
  configEntries,
  configValues,
  configWith,
  configWithout,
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

/** For {@link writeConfig}, which gives every byte back: one of a line not in UTF-8 is U+DC00 + it. */
export async function configFile(fs: GitFs, dir: string) {
  const path = joinPath(await gitdirOf(fs, dir), 'config');
  return readFile(fs, path);
}

async function readFile(fs: GitFs, path: string) {
  const bytes = await fs.promises.readFile(path).catch(absentOnProbe);
  if (bytes === false) return { path, text: '', exists: false };
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let text = '';
  for (let start = 0, end = 0; start < bytes.length; start = end) {
    end = (bytes as Uint8Array).indexOf(0x0a, start) + 1 || bytes.length;
    const line = (bytes as Uint8Array).subarray(start, end);
    try {
      text += utf8.decode(line);
    } catch {
      for (const byte of line) text += String.fromCharCode(byte < 0x80 ? byte : 0xdc00 + byte);
    }
  }
  return { path, text, exists: true };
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

/** Guest paths only. An explicit GIT_CONFIG_GLOBAL replaces both user files. */
export function globalConfigPaths(home?: string, xdg?: string, override?: string): string[] {
  if (override !== undefined) return [override];
  const base = xdg || (home && joinPath(home, '.config'));
  return [
    ...(base ? [joinPath(base, 'git/config')] : []),
    ...(home ? [joinPath(home, '.gitconfig')] : []),
  ];
}

type Scope = 'local' | 'global' | 'all' | 'outside';

/** Validate files separately. A global query uses just the last existing user file. */
async function sources(fs: GitFs, dir: string, scope: Scope) {
  const files = [];
  for (const path of fs.globalConfig ?? []) {
    const file = await readFile(fs, path);
    if (!file.exists) continue;
    files.push({ entries: configEntries(file.text, path), origin: `file:${path}` });
  }
  if (scope === 'global') return files.slice(-1);
  if (scope === 'local') files.length = 0;
  if (scope !== 'outside') {
    const local = await configFile(fs, dir).catch(absentOnProbe);
    if (local !== false && local.exists)
      files.push({ entries: configEntries(local.text), origin: 'file:.git/config' });
  }
  if (scope !== 'local' && fs.commandConfig)
    files.push({ entries: configEntries(fs.commandConfig), origin: 'command line:' });
  return files;
}

export async function listConfig(fs: GitFs, dir: string, scope: Scope) {
  const files = await sources(fs, dir, scope);
  if (!files.length && (scope === 'local' || scope === 'global')) return undefined;
  return files.flatMap(({ entries, origin }) =>
    entries.map((entry) => ({
      key: entry.section ? `${sectionOf(entry)}.${entry.name}` : entry.name,
      value: entry.value,
      origin,
    })),
  );
}

/** Parse each file independently. Neither a section nor a continued line spans two files. */
export async function settings(fs: GitFs, dir: string) {
  return (await sources(fs, dir, 'all')).flatMap((file) => file.entries);
}

export async function getSetting(
  fs: GitFs,
  dir: string,
  key: string,
  bare?: string,
): Promise<string | undefined> {
  return configValues(await settings(fs, dir), key, bare).at(-1);
}

/** As git reads a boolean: a key without `=` is `true`. */
export const getSwitch = (fs: GitFs, dir: string, key: string): Promise<string | undefined> =>
  getSetting(fs, dir, key, 'true');

/** Never create an unsigned commit when the user requires a signature. */
export function assertUnsignedCommit(value: string | undefined): void {
  if (value !== undefined && configBoolean(value) !== false)
    throw new NotImplementedError(
      'git.commit.gpgSign',
      'Signing is unavailable. To commit unsigned, use git config commit.gpgsign false or git commit --no-gpg-sign',
    );
}

/** Off: a file of the target's text stands for a link. */
export const tracksLinks = async (fs: GitFs, dir: string) =>
  configBoolean((await getSwitch(fs, dir, 'core.symlinks')) ?? 'true') !== false;

export const tracksFileMode = async (fs: GitFs, dir: string) =>
  configBoolean((await getSwitch(fs, dir, 'core.filemode')) ?? 'true') !== false;

/** All values of a key, in order. */
export const getSettings = async (fs: GitFs, dir: string, key: string): Promise<string[]> =>
  configValues(await settings(fs, dir), key);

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
  file?: string,
): Promise<void> {
  const { path, text } = file === undefined ? await configFile(fs, dir) : await readFile(fs, file);
  if (file !== undefined) configEntries(text, path);
  if (!add && configValues(text, key).length > 1) throw new SeveralValuesError(key, keyName(key));
  await writeConfig(fs, path, configWith(text, key, value, add));
}

/** Of several urls the last, as isomorphic-git's fetch and push take it. */
export const listRemotes = async (fs: GitFs, dir: string): Promise<RemoteEntry[]> =>
  remotesOf(await settings(fs, dir));

/** Of `.git/config` alone: a user file may set `remote.origin.prune` and leave the name free. */
export const localRemotes = async (fs: GitFs, dir: string): Promise<RemoteEntry[]> =>
  remotesOf(configEntries((await configFile(fs, dir)).text));

function remotesOf(entries: ConfigEntry[]): RemoteEntry[] {
  const urls = new Map<string, string>();
  for (const { section, subsection, name, value } of linkEntries(entries)) {
    if (section !== 'remote' || subsection === undefined) continue;
    urls.set(subsection, (name === 'url' ? value : urls.get(subsection)) ?? '');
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
  const names = (await localRemotes(fs, dir)).map((entry) => entry.remote);
  if (names.includes(remote)) throw new RemoteError(`remote ${remote} already exists.`, 3);
  assertFetchable([...(await listRemotes(fs, dir)).map((entry) => entry.remote), remote]);
  const { path, text } = await configFile(fs, dir);
  const added = configWith(text, `remote.${remote}.url`, url);
  await writeConfig(fs, path, configWith(added, `remote.${remote}.fetch`, fetchOf(remote)));
}

export async function removeRemote(fs: GitFs, dir: string, remote: string): Promise<void> {
  if (!(await localRemotes(fs, dir)).some((entry) => entry.remote === remote)) {
    throw new RemoteError(`No such remote: '${remote}'`, 2);
  }
  const { path, text } = await configFile(fs, dir);
  const without = configWithout(text, `remote.${remote}`);
  if (without === text) {
    throw new RemoteError(`Could not remove config section 'remote.${remote}'`, 1);
  }
  await writeConfig(fs, path, without);
}
