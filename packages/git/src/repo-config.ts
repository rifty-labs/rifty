/** `.git/config` of a repository, read and written by git's grammar ({@link configValue}). */
import { joinPath } from '@riftydev/vfs/internal';
import { configValue, configValues, configWith, configWithout } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './switch-tree.ts';

export async function configFile(fs: GitFs, dir: string): Promise<{ path: string; text: string }> {
  const path = joinPath(await gitdirOf(fs, dir), 'config');
  const text = await fs.promises.readFile(path, 'utf8').catch(absentOnProbe);
  return { path, text: String(text || '') };
}

export async function getSetting(
  fs: GitFs,
  dir: string,
  key: string,
  bare?: string,
): Promise<string | undefined> {
  const file = await configFile(fs, dir).catch(absentOnProbe);
  return file ? configValue(file.text, key, bare) : undefined;
}

/** All values of a key, in order; the file is read once. */
export async function settingsOf(fs: GitFs, dir: string): Promise<(key: string) => string[]> {
  const { text } = await configFile(fs, dir);
  return (key) => configValues(text, key);
}

/** Reads the config; the result writes the settings at once. */
export async function setSettings(
  fs: GitFs,
  dir: string,
  settings: readonly (readonly [key: string, value: string])[],
): Promise<() => Promise<void>> {
  const { path, text } = await configFile(fs, dir);
  const next = settings.reduce((config, [key, value]) => configWith(config, key, value), text);
  return () => fs.promises.writeFile(path, next);
}

export async function setSetting(
  fs: GitFs,
  dir: string,
  key: string,
  value: string,
): Promise<void> {
  await (await setSettings(fs, dir, [[key, value]]))();
}

export async function removeRemote(fs: GitFs, dir: string, remote: string): Promise<void> {
  const { path, text } = await configFile(fs, dir);
  await fs.promises.writeFile(path, configWithout(text, `remote.${remote}`));
}
