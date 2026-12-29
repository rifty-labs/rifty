import { configBoolean, isBinary, type makeGit } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
import { attributesOf } from './_git-attributes.ts';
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
  const files = new Set(await g.listNamed());
  const changed = new Set<string>();
  // An old path that no longer occurs in the index can still obstruct a backup.
  for (const { before, filepath } of (await g.stagedNames(undefined, [], false)).files) {
    changed.add(filepath);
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
  // The task's fixes are added by name.
  for (const name of changed) assertNoPattern(name, 'add');
  await assertOnlyNamed(g, 'add', [...changed], (path) => path, { disk: true });
  const indexed = new Map<string, Uint8Array | undefined>();
  for (const { filepath, before } of await g.worktreeChanges()) {
    changed.add(filepath);
    indexed.set(filepath, before?.bytes);
  }
  const hasCRLF = (data: Uint8Array) => {
    for (let i = data.indexOf(13); i >= 0; i = data.indexOf(13, i + 1))
      if (data[i + 1] === 10) return true;
    return false;
  };
  for (const [file, settings] of await attributesOf(g, fs, root, changed, files, refuse)) {
    let converted: 'text' | 'auto' | 'no' | undefined;
    let eol = false;
    for (const key of settings) {
      if (key === '-text' || key === 'binary') converted = 'no';
      else if (key === 'text=auto') converted = 'auto';
      else if (key === 'text') converted = 'text';
      else if (key === 'eol=lf') eol = true;
      else if (
        !/^(?:[-!]?(?:diff|merge|linguist-[\w-]+|export-[\w-]+|whitespace)(?:=.+)?)$/.test(key)
      )
        refuse('.gitattributes');
    }
    if (eol) converted ??= 'text';
    if (!converted || converted === 'no') continue;
    const path = joinPath(root, file);
    const disk = lstatOrNull(fs, path)?.isFile ? fs.readFileBytesSync(path) : undefined;
    for (const bytes of [indexed.get(file), disk])
      if (bytes && hasCRLF(bytes) && !(converted === 'auto' && isBinary(bytes)))
        refuse('.gitattributes');
  }
}
