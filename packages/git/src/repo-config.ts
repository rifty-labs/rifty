/** `.git/config` of a repository, read and written by git's grammar ({@link configValue}). */
import { joinPath } from '@riftydev/vfs/internal';
import { GitConfigManager } from 'isomorphic-git/managers';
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
  let config = configWith(text, key, value);
  if (key.toLowerCase() === 'core.autocrlf' && (await seenAutocrlf(config)) !== value) {
    config = configWith(text, key, value, true);
  }
  await fs.promises.writeFile(path, config);
}

/**
 * isomorphic-git loses a CR git keeps. Where its own reader passes `core.autocrlf` over, under
 * `[core] # mine`, the setting must not start to count: only `git config` puts it in its sight.
 * TODO(backlog: shell/git-autocrlf)
 */
export async function seenAutocrlf(config: string): Promise<string | undefined> {
  const own = await GitConfigManager.get({ fs: { read: async () => config }, gitdir: '' });
  const value: unknown = await own.get('core.autocrlf');
  return value === undefined ? undefined : String(value);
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

export const fetchOf = (remote: string): string => `+refs/heads/*:refs/remotes/${remote}/*`;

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
  const { path, text } = await configFile(fs, dir);
  const added = configWith(text, `remote.${remote}.url`, url);
  await fs.promises.writeFile(path, configWith(added, `remote.${remote}.fetch`, fetchOf(remote)));
}

/** A new branch that follows `remote`'s `branch`. */
export async function followRemote(
  fs: GitFs,
  dir: string,
  ref: string,
  { remote, branch }: { readonly remote: string; readonly branch: string },
): Promise<void> {
  const { path, text } = await configFile(fs, dir);
  const added = configWith(text, `branch.${ref}.remote`, remote);
  await fs.promises.writeFile(
    path,
    configWith(added, `branch.${ref}.merge`, `refs/heads/${branch}`),
  );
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
  await fs.promises.writeFile(path, without);
}
