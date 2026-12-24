/** `.git/config` of a repository, read and written by git's grammar ({@link configValue}). */
import { joinPath } from '@riftydev/vfs/internal';
import { configValue, configWith, configWithout } from './config-text.ts';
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

export async function setSetting(
  fs: GitFs,
  dir: string,
  key: string,
  value: string,
): Promise<void> {
  const { path, text } = await configFile(fs, dir);
  await fs.promises.writeFile(path, configWith(text, key, value));
}

export async function removeRemote(fs: GitFs, dir: string, remote: string): Promise<void> {
  const { path, text } = await configFile(fs, dir);
  await fs.promises.writeFile(path, configWithout(text, `remote.${remote}`));
}
