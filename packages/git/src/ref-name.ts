/**
 * `git check-ref-format --branch`, and what isomorphic-git writes: it takes no `v2./x`, git does.
 */
export function isRefName(name: string): boolean {
  const control = [...name].some((char) => char <= ' ' || char === '\x7f');
  return !control && !/^-|^HEAD$|^@$|(^|[/.])([/.]|$)|@\{|[~^:?*[\\]|\.lock(\/|$)/.test(name);
}

/** A name git takes, `v2./x` too: under `.git/refs` it tells refs from other files. */
export const isRef = (name: string): boolean => isRefName(name.replace(/(?<=[^/.])\.\//g, '/'));
