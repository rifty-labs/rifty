import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { gitdirOf } from './switch-tree.ts';

/** Commits whose parents were not fetched: git reads them as having none, also where one is here. */
export async function shallowCommits({
  fs,
  dir,
}: { fs: GitFs; dir: string }): Promise<Set<string>> {
  const path = `${await gitdirOf(fs, dir)}/shallow`;
  const listed = await fs.promises.readFile(path, 'utf8').catch(absentOnProbe);
  return new Set(
    String(listed || '')
      .split('\n')
      .filter(Boolean),
  );
}
