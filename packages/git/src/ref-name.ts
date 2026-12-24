/**
 * `git check-ref-format --branch`, and what isomorphic-git writes: it takes no `v2./x`, git does.
 * Under `.git/refs` it tells refs from other files.
 */
export function isRefName(name: string): boolean {
  const control = [...name].some((char) => char <= ' ' || char === '\x7f');
  return !control && !/^-|^HEAD$|^@$|(^|[/.])([/.]|$)|@\{|[~^:?*[\\]|\.lock(\/|$)/.test(name);
}
