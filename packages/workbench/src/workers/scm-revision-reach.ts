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
   * `.gitignore`, the root): those also drop what was remembered. */
  candidates(reach: readonly string[] | null): readonly string[] | 'all';
  /** Inside a consistent read: no candidate can change the answer. */
  unreported(candidates: readonly string[]): Promise<boolean>;
  /** A refresh is reading the tree. */
  forget(): void;
}

// Upstream follows ignore links and joins names using Windows separators.
// Either can make an unrelated write visible outside its literal subtree.
export function unboundedScmReach(fs: OwnerVfsAuthority, root: string): boolean {
  const gitDir = `${root}/.git`;
  if (
    fs.someEntry(
      (path, kind) =>
        (path.includes('\\') && containsPath(root, path)) ||
        (kind === 'link' &&
          (containsPath(gitDir, path) ||
            (containsPath(root, path) && path.endsWith('/.gitignore')))),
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
  unboundedReach: () => boolean,
): ScmRevisionReach {
  const skipped = new Set<string>();
  // Explicit metadata writes invalidate this even under an ignored prefix.
  let unbounded: boolean | null = null;

  /** Repo-relative path and its prefixes top-down, or a verdict that needs no Git read. */
  const classify = (path: string): 'outside' | 'skipped' | 'all' | readonly string[] => {
    if (containsPath(path, root)) return 'all';
    if (!containsPath(root, path)) return 'outside';
    const relative = path.slice(root.length + 1);
    if (relative === '.git' || relative.startsWith('.git/') || relative.includes('\\'))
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
        if (verdict === 'all') {
          skipped.clear();
          unbounded = null;
          return 'all';
        }
        unbounded ??= unboundedReach();
        if (unbounded) return 'all';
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
    forget() {
      skipped.clear();
      unbounded = null;
    },
  });
}
