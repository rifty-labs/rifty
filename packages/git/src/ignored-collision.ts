import { joinPath } from '@riftydev/vfs/internal';
import ignore from 'ignore';
import git from 'isomorphic-git';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';

/**
 * git may overwrite the untracked file at `path`: the ignore rules cover it. git.isIgnored always
 * folds case. An overwrite needs the repository's actual rule.
 */
export async function ignoredCollision(
  repo: { fs: GitFs; dir: string; gitdir: string },
  path: string,
): Promise<boolean> {
  const ignorecase = Boolean(await git.getConfig({ ...repo, path: 'core.ignorecase' }));
  const parts = path.split('/');
  const scopes = [];
  let dir = repo.dir;
  for (const [i, name] of parts.entries()) {
    const rules = await repo.fs.promises
      .readFile(joinPath(dir, '.gitignore'), 'utf8')
      .catch(absentOnProbe);
    if (rules) scopes.push({ start: i, matcher: ignore({ ignorecase }).add(String(rules)) });
    const directory = i < parts.length - 1;
    let ignored = false;
    for (const { start, matcher } of scopes) {
      const relative = parts.slice(start, i + 1).join('/') + (directory ? '/' : '');
      const match = matcher.test(relative);
      if (match.ignored || match.unignored) ignored = match.ignored;
      // A deeper rule can re-include this directory. Don't let this scope
      // independently prune it again while testing the next component.
      if (directory && match.ignored) matcher.add(`!${'/*'.repeat(i - start + 1)}/`);
    }
    if (ignored) return true;
    dir = joinPath(dir, name);
  }
  return false;
}
