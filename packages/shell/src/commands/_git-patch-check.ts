import { configBoolean, isBinary, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { basename, joinPath } from '@riftydev/vfs/internal';
import { type Attributes, attributesOf } from './_git-attributes.ts';
import { assertNoPattern, assertOnlyNamed } from './_git-pathspec.ts';
import { type commandFileSystem, lstatOrNull } from './_shared.ts';

// lint-staged 16 can hide changes even after a failed backup. Check before the
// staged file list goes out, while both the worktree and the index are untouched.
export async function checkPatchRoundTrip(
  g: ReturnType<typeof makeGit>,
  fs: ReturnType<typeof commandFileSystem>,
  root: string,
) {
  const refuse = (why: string): never => {
    throw new NotImplementedError('git.diff.raw', why);
  };
  if (configBoolean((await g.getConfig('core.autocrlf', 'true')) ?? 'false') !== false)
    refuse('core.autocrlf');
  if ((await g.getConfig('core.attributesfile', 'true')) !== undefined)
    refuse('core.attributesFile');
  const crlf = (await g.getConfig('core.eol', 'true'))?.toLowerCase() === 'crlf';
  const files = new Set(await g.listNamed());
  const changed = new Set<string>();
  // An old path that no longer occurs in the index can still obstruct a backup.
  for (const { before, after, filepath } of (await g.stagedNames(undefined, [], false)).files) {
    if (after) changed.add(filepath);
    if (before?.mode === 0o160000) refuse('git.stash.submodule');
    if (before) files.add(before.filepath);
  }
  const dirs = new Set<string>();
  for (const path of files) {
    if (path.endsWith('/')) refuse('git.stash.submodule');
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1))
      dirs.add(path.slice(0, i));
  }
  for (const dir of dirs) {
    const stat = lstatOrNull(fs, joinPath(root, dir));
    if (files.has(dir) || (stat && !stat.isDirectory)) refuse('git.stash.directory-replacement');
  }
  for (const name of files)
    if (lstatOrNull(fs, joinPath(root, name))?.isDirectory)
      refuse('git.stash.directory-replacement');
  const local = await g.worktreeChanges();
  // It hides the edits of what is staged too, and names those files to `restore` and `add`.
  const hidden = local.filter(({ filepath }) => changed.has(filepath));
  for (const name of changed) assertNoPattern(name, 'add');
  await assertOnlyNamed(
    g,
    'restore',
    hidden.map(({ filepath }) => filepath),
    (path) => path,
  );
  const indexed = new Map(local.map(({ filepath, before }) => [filepath, before?.bytes] as const));
  const paths = [...new Set([...changed, ...indexed.keys()])];
  for (const { filepath, after } of local)
    if (basename(filepath) === '.gitattributes' && after && after.mode >> 12 !== 8)
      refuse(filepath);
  const rules = hidden.filter(({ filepath }) => basename(filepath) === '.gitattributes');
  const said = [...(await attributesOf(g, fs, root, paths))];
  // The rules of the index stand while the edits are hidden.
  if (rules.length)
    said.push(
      ...(await attributesOf(
        g,
        fs,
        root,
        paths,
        new Map(rules.map(({ filepath, before }) => [filepath, before?.bytes])),
      )),
    );
  for (const [file, attributes] of said) {
    const change = conversion(attributes, crlf);
    if (change === 'other') refuse(`.gitattributes: ${file}`);
    if (change === 'none') continue;
    const path = joinPath(root, file);
    const disk = lstatOrNull(fs, path)?.isFile ? fs.readFileBytesSync(path) : undefined;
    for (const bytes of [indexed.get(file), disk])
      if (bytes && hasCRLF(bytes) && !(change === 'auto' && isBinary(bytes)))
        refuse(`.gitattributes: ${file}`);
  }
}

const hasCRLF = (data: Uint8Array) => {
  for (let i = data.indexOf(13); i >= 0; i = data.indexOf(13, i + 1))
    if (data[i + 1] === 10) return true;
  return false;
};

/** What git does with CRLF of such a file; `other`: it may write other bytes to the disk or the index. */
function conversion(attributes: Attributes, crlf: boolean): 'none' | 'lf' | 'auto' | 'other' {
  if (attributes.get('ident') === true) return 'other';
  if (['filter', 'working-tree-encoding'].some((name) => typeof attributes.get(name) === 'string'))
    return 'other';
  if (attributes.has('crlf')) return 'other'; // the old name of `text`
  const [text, eol] = [attributes.get('text'), attributes.get('eol')];
  if (text === false || (text === undefined && eol === undefined)) return 'none';
  if ((eol === undefined ? crlf : eol !== 'lf') || (typeof text === 'string' && text !== 'auto'))
    return 'other';
  return text === 'auto' ? 'auto' : 'lf';
}
