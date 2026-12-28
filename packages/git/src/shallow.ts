import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './repo-config.ts';

type Repo = { fs: GitFs; dir: string };

/** Commits whose parents were not fetched, one a line. */
async function readShallow({ fs, dir }: Repo) {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  return fs.promises.readFile(path, 'utf8').catch(absentOnProbe);
}

export async function shallowText(repo: Repo): Promise<string> {
  return String((await readShallow(repo)) || '');
}

export async function isShallow(repo: Repo): Promise<boolean> {
  const text = await readShallow(repo);
  if (text === false) return false;
  for (const line of String(text).match(/[^\n]*\n|[^\n]+$/g) ?? [])
    if (!/^[a-f0-9]{40}/i.test(line)) throw new Error(`bad shallow line: ${line}`);
  return true;
}

/** git reads them as having no parents, also where one is here. */
export const shallowCommits = async (repo: Repo): Promise<Set<string>> =>
  new Set((await shallowText(repo)).match(/[0-9a-f]{40}/g));
