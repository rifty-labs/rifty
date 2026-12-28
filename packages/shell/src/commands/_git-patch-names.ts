/** The names of files in a patch. */
import { NotImplementedError } from '@riftydev/io';
import { isAbsolute } from '@riftydev/vfs/internal';

export function patchPath(raw: string): string | null {
  const token = raw.replace(/\r$/, '').split('\t', 1)[0] ?? '';
  if (token === '/dev/null') return null;
  if (token === '' || token.startsWith('"')) throw new NotImplementedError('git.apply.path');
  // git takes one directory off, whatever its name: `a/`, `old/`, those of `diff.mnemonicPrefix`.
  const stripped = token.slice(token.indexOf('/') + 1);
  if (stripped === '' || isAbsolute(token) || isAbsolute(stripped))
    throw new NotImplementedError('git.apply.path');
  const parts = stripped.split('/').filter((p) => p.length > 0);
  if (parts.length === 0 || parts.some((p) => p === '..')) {
    throw new NotImplementedError('git.apply.path');
  }
  return parts.join('/');
}

/** The path a `diff --git a/x b/x` names twice: it may have spaces. */
export function pathNamedTwice(line: string): string | null {
  const names = line.slice('diff --git '.length);
  const below = (name: string) => name.slice(name.indexOf('/') + 1);
  for (let at = names.indexOf(' '); at > 0; at = names.indexOf(' ', at + 1)) {
    const [one, two] = [names.slice(0, at), names.slice(at + 1)];
    if (one.includes('/') && two.includes('/') && below(one) === below(two)) return patchPath(one);
  }
  return null;
}

export function diffGitPaths(line: string): string[] | null {
  try {
    const head = line.replace(/\r$/, '');
    const path = pathNamedTwice(head);
    if (path !== null) return [path];
    const match = /^diff --git\s+(\S+)\s+(\S+)$/.exec(head);
    if (!match) return null;
    return [patchPath(match[1] as string), patchPath(match[2] as string)].filter(
      (path): path is string => path !== null,
    );
  } catch {
    return null;
  }
}
