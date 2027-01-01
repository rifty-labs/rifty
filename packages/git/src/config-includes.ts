/**
 * The files `include.path` and `includeIf.<condition>.path` name, read as git 2.53 reads them
 * (`config.c`): each in place of its directive, a relative path from the file that names it, a
 * missing file passed over, the 11th file deep fatal (a cycle too). Writes never go there.
 */
import { NotImplementedError } from '@riftydev/io';
import { isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import { headerText, includeItems } from './config-text.ts';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { byteText, pathText, readPattern, take } from './wildmatch.ts';

/** `file`: the name git prints, `path`: where it is read. */
export interface ConfigSource {
  readonly text: string;
  readonly file: string;
  readonly path: string;
}
interface Read {
  readonly fs: GitFs;
  /** The repository's own, or the one a `.git` file names. */
  readonly gitdir: string;
  readonly dir: string;
  readonly load: (path: string) => Promise<string>;
  /** Read at the first `onbranch:`, once. */
  branch?: Promise<string | undefined>;
}

const MAX_DEPTH = 10;

const badLine = (line: number, file: string) =>
  new NotImplementedError('git.config', `bad config line ${line} in file ${file}`);

/** git's `interpolate_path`: `~/` is HOME, the real one where git asks for it; undefined: none. */
async function interpolated(fs: GitFs, path: string, real: boolean): Promise<string | undefined> {
  if (!path.startsWith('~')) {
    if (path.startsWith('%(prefix)/')) throw new NotImplementedError('git.config.include.prefix');
    return path;
  }
  const slash = path.indexOf('/');
  if (slash !== 1 && path !== '~') throw new NotImplementedError('git.config.include.user', path);
  if (!fs.home) return undefined;
  const home = real ? await realpath(fs, fs.home) : fs.home;
  return home + path.slice(1);
}

const realpath = async (fs: GitFs, path: string): Promise<string> =>
  fs.promises.realpath ? fs.promises.realpath(normalizePath(path)) : normalizePath(path);

/** WM_PATHNAME, and WM_CASEFOLD for `fold`. */
function wildmatch(pattern: string, text: string, fold = false): boolean {
  const pieces = readPattern(byteText(pattern), fold);
  return pieces !== undefined && take(pieces, pathText(text, fold), 0);
}

/** `gitdir:` and `gitdir/i:`: the real gitdir, else as git wrote its path. */
async function inGitdir(read: Read, from: ConfigSource, given: string, fold: boolean) {
  let pattern = (await interpolated(read.fs, given, true)) ?? given;
  let prefix = 0;
  if (pattern.startsWith('./')) {
    const real = await realpath(read.fs, from.path);
    pattern = real.slice(0, real.lastIndexOf('/')) + pattern.slice(1);
    prefix = real.lastIndexOf('/') + 1;
  } else if (!isAbsolute(pattern)) pattern = `**/${pattern}`;
  if (pattern.endsWith('/')) pattern += '**';
  // Only a pattern that does not match tries the other path: not a prefix of another.
  const literal = pathText(pattern.slice(0, prefix), fold);
  const matches = (text: string) => wildmatch(pattern.slice(prefix), text.slice(prefix), fold);
  const { fs, dir, gitdir } = read;
  const absolute = isAbsolute(gitdir) ? gitdir : joinPath(dir, gitdir);
  const real = await realpath(fs, absolute);
  if (real.length < prefix || pathText(real.slice(0, prefix), fold) !== literal) return false;
  if (matches(real)) return true;
  // A `.git` file names the real one. Else git stands in the top of the worktree and names its
  // `.git` by PWD, where PWD is that directory by another name (`strbuf_add_absolute_path`).
  let logical = real;
  if (absolute === joinPath(dir, '.git') && fs.pwd && fs.pwd !== dir) {
    const there = await realpath(fs, fs.pwd).catch(absentOnProbe);
    if (there === (await realpath(fs, dir))) logical = joinPath(fs.pwd, '.git');
  }
  if (logical.length < prefix || pathText(logical.slice(0, prefix), fold) !== literal) return false;
  return logical !== real && matches(logical);
}

/**
 * The branch HEAD names through symbolic refs, born or not (`refs_resolve_ref_unsafe`, at most 5);
 * none where HEAD holds a commit.
 */
async function branchOf({ fs, gitdir }: Read): Promise<string | undefined> {
  let ref = 'HEAD';
  for (let links = 0; links <= 5; links++) {
    const text = await fs.promises.readFile(joinPath(gitdir, ref), 'utf8').catch(absentOnProbe);
    const to = /^ref:[ \t]*(\S+)\s*$/.exec(String(text || ''))?.[1];
    if (to === undefined) return links && ref.startsWith('refs/heads/') ? ref.slice(11) : undefined;
    ref = to;
  }
  return undefined;
}

async function onBranch(read: Read, pattern: string): Promise<boolean> {
  read.branch ??= branchOf(read);
  const name = await read.branch;
  return name !== undefined && wildmatch(pattern.endsWith('/') ? `${pattern}**` : pattern, name);
}

async function holds(read: Read, from: ConfigSource, condition: string): Promise<boolean> {
  const [, kind, rest = ''] =
    /^(gitdir:|gitdir\/i:|onbranch:|hasconfig:remote\.\*\.url:)?(.*)$/s.exec(
      condition,
    ) as RegExpExecArray;
  if (kind === 'gitdir:' || kind === 'gitdir/i:')
    return inGitdir(read, from, rest, kind !== 'gitdir:');
  if (kind === 'onbranch:') return onBranch(read, rest);
  if (kind === undefined) return false; // git: an unknown condition is false.
  throw new NotImplementedError(`git.config.includeIf.${kind.slice(0, -1)}`, condition);
}

/** Where the file a directive names is, and the name git prints for it. */
async function target(read: Read, from: ConfigSource, value: string, line: number) {
  const path = await interpolated(read.fs, value, false);
  if (path === undefined) throw badLine(line, from.file);
  if (isAbsolute(path)) return { file: path, path };
  // As git, not normalized: `.git/../x`.
  const cut = (name: string) => name.slice(0, name.lastIndexOf('/') + 1);
  return { file: cut(from.file) + path, path: cut(from.path) + path };
}

async function walk(read: Read, from: ConfigSource, depth: number, out: ConfigSource[]) {
  // No directive without the word; most files have none.
  if (!/include/i.test(from.text)) {
    out.push(from);
    return;
  }
  let [start, header] = [0, ''];
  for (const { section, condition, value, end, line } of includeItems(from.text, from.file)) {
    if (condition !== undefined && !(await holds(read, from, condition))) continue;
    if (value === undefined) throw badLine(line, from.file);
    const { file, path } = await target(read, from, value, line);
    const text = await read.load(path).catch((error: unknown): boolean => {
      if ((error as { code?: unknown }).code === 'EISDIR') return true as const;
      return absentOnProbe(error);
    });
    if (text === false) continue;
    if (depth + 1 > MAX_DEPTH)
      throw new Error(
        `exceeded maximum include depth (${MAX_DEPTH}) while including\n\t${file}\nfrom\n\t${from.file}\nThis might be due to circular includes.`,
      );
    if (text === true) throw badLine(line, from.file);
    out.push({ ...from, text: header + from.text.slice(start, end) });
    await walk(read, { text, file, path }, depth + 1, out);
    [start, header] = [end, headerText(section, condition)];
  }
  out.push({ ...from, text: header + from.text.slice(start) });
}

/**
 * The files in git's order with what they include: a file cut where it names another, its rest
 * under the header of its section again.
 */
export async function withIncludes(
  fs: GitFs,
  dir: string,
  gitdir: string,
  files: readonly ConfigSource[],
  load: (path: string) => Promise<string>,
): Promise<ConfigSource[]> {
  const read: Read = { fs, dir, gitdir, load };
  const out: ConfigSource[] = [];
  for (const file of files) await walk(read, file, 0, out);
  return out;
}
