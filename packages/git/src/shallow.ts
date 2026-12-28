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

/** git reads them as having no parents, also where one is here. */
export async function shallowCommits(repo: Repo): Promise<Set<string>> {
  const text = await shallowText(repo);
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? [])
    if (!/^[a-f0-9]{40}/i.test(line)) throw new Error(`bad shallow line: ${line}`);
  return new Set(text.toLowerCase().match(/^[0-9a-f]{40}/gm));
}

export async function isShallow(repo: Repo): Promise<boolean> {
  await shallowCommits(repo);
  return (await readShallow(repo)) !== false;
}
