/** `.git/config` of a repository, read and written by git's grammar ({@link configValue}). */
import { joinPath } from '@riftydev/vfs/internal';
import { configEntries, configValue, configWith, configWithout } from './config-text.ts';
import { RemoteError, isRefName } from './errors.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import type { RemoteEntry } from './types.ts';

export async function gitdirOf(fs: GitFs, dir: string): Promise<string> {
  const dotgit = joinPath(dir, '.git');
  // The adapter resolves relative gitdir pointers against the physical worktree.
  return (await fs.promises.stat(dotgit)).isFile()
    ? String(await fs.promises.readFile(dotgit, 'utf8')).slice('gitdir: '.length)
    : dotgit;
}

async function configFile(fs: GitFs, dir: string): Promise<{ path: string; text: string }> {
  const path = joinPath(await gitdirOf(fs, dir), 'config');
  const text = await fs.promises.readFile(path, 'utf8').catch(absentOnProbe);
  return { path, text: String(text || '') };
}

export async function getSetting(fs: GitFs, dir: string, key: string): Promise<string | undefined> {
  const file = await configFile(fs, dir).catch(absentOnProbe);
  return file ? configValue(file.text, key) : undefined;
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

/** Of several urls the last, as isomorphic-git's fetch and push take it. */
export async function listRemotes(fs: GitFs, dir: string): Promise<RemoteEntry[]> {
  const urls = new Map<string, string>();
  const file = await configFile(fs, dir).catch(absentOnProbe);
  for (const { section, subsection, name, value } of configEntries(file ? file.text : '')) {
    if (section !== 'remote' || subsection === undefined) continue;
    urls.set(subsection, (name === 'url' ? value : urls.get(subsection)) ?? '');
  }
  return [...urls.keys()].sort().map((remote) => ({ remote, url: urls.get(remote) ?? '' }));
}

export async function addRemote(
  fs: GitFs,
  dir: string,
  remote: string,
  url: string,
): Promise<void> {
  if (!isRefName(remote)) throw new Error(`'${remote}' is not a valid remote name`);
  if ((await listRemotes(fs, dir)).some((entry) => entry.remote === remote)) {
    throw new RemoteError(`remote ${remote} already exists.`, 3);
  }
  await setSetting(fs, dir, `remote.${remote}.url`, url);
  await setSetting(fs, dir, `remote.${remote}.fetch`, `+refs/heads/*:refs/remotes/${remote}/*`);
}

/** A new branch that follows `remote`'s `branch`. */
export async function followRemote(
  fs: GitFs,
  dir: string,
  ref: string,
  { remote, branch }: { readonly remote: string; readonly branch: string },
): Promise<void> {
  await setSetting(fs, dir, `branch.${ref}.remote`, remote);
  await setSetting(fs, dir, `branch.${ref}.merge`, `refs/heads/${branch}`);
}

export async function removeRemote(fs: GitFs, dir: string, remote: string): Promise<void> {
  if (!(await listRemotes(fs, dir)).some((entry) => entry.remote === remote)) {
    throw new RemoteError(`No such remote: '${remote}'`, 2);
  }
  const { path, text } = await configFile(fs, dir);
  await fs.promises.writeFile(path, configWithout(text, `remote.${remote}`));
}
