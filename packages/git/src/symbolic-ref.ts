/** `git symbolic-ref <name>`: where a symbolic ref leads, through the others on the way. */
import { absentOnProbe } from './exact-read-failures.ts';
import { type GitFs, worktreeLinksAsLeaves } from './fs-adapter.ts';
import { isRef } from './ref-name.ts';
import { MOST_READ, RULES, refsMeant, withoutEnd } from './refs.ts';
import { gitdirOf } from './repo-config.ts';

type Repo = { fs: GitFs; dir: string };

/** `refs_shorten_unambiguous_ref(…, 0)`: no ref of a rule before its own answers to the short name. */
async function shortened(repo: Repo, ref: string): Promise<string> {
  for (let rule = RULES.length - 1; rule > 0; rule--) {
    const [before, after] = RULES[rule]!;
    const fits = ref.startsWith(before) && ref.endsWith(after);
    if (!fits || ref.length <= before.length + after.length) continue;
    const short = ref.slice(before.length, ref.length - after.length);
    const found = new Set((await refsMeant(repo, short)).map((meant) => meant.ref));
    const earlier = RULES.slice(0, rule).map(([b, a]) => `${b}${short}${a}`);
    if (!earlier.some((other) => found.has(other))) return short;
  }
  return ref;
}

/**
 * The last ref of the row `name` starts, `short` as `--short` prints it. `undefined`: `name` is no
 * symbolic ref; `null`: git reads no ref by that name (a bad name or a broken ref on the way, a row
 * too long).
 */
export async function symbolicRef(
  { fs, dir }: Repo,
  name: string,
  short: boolean,
): Promise<string | undefined | null> {
  // It reads what a `.git` file names.
  const repo = { fs: worktreeLinksAsLeaves(fs, dir), dir };
  const gitdir = await gitdirOf(repo.fs, dir);
  let ref = name;
  for (let read = 0; read < MOST_READ; read++) {
    if (ref !== 'HEAD' && !isRef(ref)) return null;
    const file = await repo.fs.promises.readFile(`${gitdir}/${ref}`, 'utf8').catch(absentOnProbe);
    const value = file === false ? undefined : withoutEnd(String(file));
    // Not `\s` and `.`: a name may have U+2028 in it.
    const [, target] = /^ref:[ \t\r\n]*([^\r\n]*)$/.exec(value ?? '') ?? [];
    if (target === undefined) {
      if (value !== undefined && !/^[0-9a-f]{40}(?=\s|$)/i.test(value)) return null;
      if (read === 0) return undefined;
      return short ? shortened(repo, ref) : ref;
    }
    ref = target;
  }
  return null;
}
