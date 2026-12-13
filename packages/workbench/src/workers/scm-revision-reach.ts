import { isAmbiguousStatusPath } from '@riftydev/git';
import { lstatOrNull } from '../glue/vfs-entries.ts';
import { containsPath } from './owner-vfs-applied-journal.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

/**
 * Which revisions can change SCM's answer (`status`, branch, log) for the repo at `root`.
 * A path outside the repo, or under a directory `git status` never descends into, cannot.
 * Skipped directories are remembered until the next refresh: what decides them (`.gitignore`
 * files, `.git`) is only ever written at a path that forces that refresh — unless Git reads its
 * metadata indirectly (links or a `gitdir:` file): its bytes then live at paths the reach
 * cannot tie to the repo, so nothing is skipped.
 */
export interface ScmRevisionReach {
  /** Paths that may change the answer, or `'all'` (unbounded reach, Git metadata, a
   * `.gitignore`, the root). */
  candidates(reach: readonly string[] | null): readonly string[] | 'all';
  /** Inside a consistent read: no candidate can change the answer. */
  unreported(candidates: readonly string[]): Promise<boolean>;
  /** Inside a consistent read: reuse the installed answer outside this subtree. */
  subtree(path: string): string | undefined;
  /** Called for every installed answer, even with an unchanged signature. */
  installed(): void;
}

// Upstream follows ignore links and can rewrite worktree names.
// Either can make an unrelated write visible outside its literal subtree.
export function unboundedScmReach(fs: OwnerVfsAuthority, root: string): boolean {
  const gitDir = `${root}/.git`;
  if (
    fs.someEntry(
      (path, kind) =>
        containsPath(root, path) &&
        (isAmbiguousStatusPath(path.slice(root.length + 1)) ||
          (kind === 'link' && (containsPath(gitDir, path) || path.endsWith('/.gitignore')))),
    )
  )
    return true;
  try {
    return !fs.lstatSync(gitDir).isDirectory;
  } catch (error) {
    // Absent: no repository metadata to read. Anything else proves nothing.
    return !(error instanceof Error && 'code' in error && error.code === 'ENOENT');
  }
}

export function createScmRevisionReach(
  root: string,
  statusSkips: (relativePath: string) => Promise<boolean>,
  fs: OwnerVfsAuthority,
): ScmRevisionReach {
  const skipped = new Set<string>();
  // A replacement can erase the only evidence of indirect rows in the previous answer.
  let baselineUnbounded = true;

  /** Repo-relative path and its prefixes top-down, or a verdict that needs no Git read. */
  const classify = (path: string): 'outside' | 'skipped' | 'all' | readonly string[] => {
    if (baselineUnbounded || containsPath(path, root)) return 'all';
    if (!containsPath(root, path)) return 'outside';
    const relative = path.slice(root.length + 1);
    if (relative === '.git' || relative.startsWith('.git/') || isAmbiguousStatusPath(relative))
      return 'all';
    const segments = relative.split('/');
    const prefixes = segments.map((_, index) => segments.slice(0, index + 1).join('/'));
    // Ignore rules are read even from an ignored `.gitignore`.
    if (segments.at(-1) === '.gitignore') return 'all';
    return prefixes.some((prefix) => skipped.has(prefix)) ? 'skipped' : prefixes;
  };

  return Object.freeze({
    candidates(reach: readonly string[] | null) {
      const found: string[] = [];
      for (const path of reach ?? [root]) {
        const verdict = classify(path);
        if (verdict === 'all') return 'all';
        if (verdict === 'outside') continue;
        // A moved directory can introduce an indirect input even under a skipped prefix.
        try {
          if (lstatOrNull(fs, path)?.isDirectory && unboundedScmReach(fs, root)) return 'all';
        } catch {
          return 'all';
        }
        if (typeof verdict !== 'string') found.push(path);
      }
      return Object.freeze(found);
    },
    async unreported(candidates: readonly string[]) {
      const reported = new Set<string>();
      for (const path of candidates) {
        const verdict = classify(path);
        if (verdict === 'all') return false;
        if (typeof verdict === 'string') continue;
        let pruned = false;
        for (const prefix of verdict) {
          if (reported.has(prefix)) continue;
          if (await statusSkips(prefix)) {
            skipped.add(prefix);
            pruned = true;
            break;
          }
          reported.add(prefix);
        }
        if (!pruned) return false;
      }
      return true;
    },
    subtree(path: string) {
      if (baselineUnbounded) return undefined;
      const stat = lstatOrNull(fs, path);
      return stat && !stat.isSymbolicLink && !unboundedScmReach(fs, root)
        ? path.slice(root.length + 1)
        : undefined;
    },
    installed() {
      skipped.clear();
      baselineUnbounded = true;
      baselineUnbounded = unboundedScmReach(fs, root);
    },
  });
}
