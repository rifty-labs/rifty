import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './repo-config.ts';

type Repo = { fs: GitFs; dir: string };

/** Commits whose parents were not fetched, one a line. */
export async function shallowText({ fs, dir }: Repo): Promise<string> {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  return String((await fs.promises.readFile(path, 'utf8').catch(absentOnProbe)) || '');
}

/** git reads them as having no parents, also where one is here. */
export const shallowCommits = async (repo: Repo): Promise<Set<string>> =>
  new Set((await shallowText(repo)).match(/[0-9a-f]{40}/g));
