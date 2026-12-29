import { configBoolean, type makeGit, readPathPattern } from '@riftydev/git';
import { NotImplementedError } from '@riftydev/io';
import { joinPath } from '@riftydev/vfs/internal';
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
  const rules = ['.gitattributes', '.git/info/attributes'];
  for (const dir of dirs) {
    const stat = lstatOrNull(fs, joinPath(root, dir));
    if (files.has(dir) || (stat && !stat.isDirectory)) refuse('git.stash.directory-replacement');
    rules.push(`${dir}/.gitattributes`);
  }
  for (const name of files)
    if (lstatOrNull(fs, joinPath(root, name))?.isDirectory)
      refuse('git.stash.directory-replacement');
  const attrs = rules.filter((name) => files.has(name) || lstatOrNull(fs, joinPath(root, name)));
  if (!attrs.length) return;
  const crlf = new Set<string>();
  const hasCRLF = (data: Uint8Array) => {
    for (let i = data.indexOf(13); i >= 0; i = data.indexOf(13, i + 1))
      if (data[i + 1] === 10) return true;
    return false;
  };
  for (const { filepath, before, after } of await g.worktreeChanges()) {
    changed.add(filepath);
    if ((before && hasCRLF(before.bytes)) || (after && hasCRLF(after.bytes))) crlf.add(filepath);
  }
  for (const name of attrs) {
    const path = joinPath(root, name);
    const stat = lstatOrNull(fs, path);
    if (!stat || stat.isSymbolicLink || stat.isDirectory) refuse(name);
    const prefix = name === '.git/info/attributes' ? '' : name.slice(0, -'.gitattributes'.length);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileBytesSync(path));
    for (const line of text.split('\n')) {
      const rule = line.trim();
      if (!rule || rule.startsWith('#')) continue;
      const [pattern, ...settings] = rule.split(/\s+/);
      if (!pattern || pattern.startsWith('[attr]') || /["\\]/.test(pattern)) refuse(name);
      const match = readPathPattern(pattern!.replace(/^\//, ''), '', true);
      for (const file of changed) {
        if (
          !file.startsWith(prefix) ||
          !match(
            pattern!.includes('/')
              ? file.slice(prefix.length)
              : file.slice(file.lastIndexOf('/') + 1),
          )
        )
          continue;
        for (const key of settings) {
          if (
            /^(?:-text|binary|[-!]?diff(?:=.+)?|merge=.+|[-!]?(?:linguist-[\w-]+|export-[\w-]+|whitespace)(?:=.+)?)$/.test(
              key,
            )
          )
            continue;
          if (!/^(?:text(?:=auto)?|eol=lf)$/.test(key) || crlf.has(file)) refuse(name);
          const stat = lstatOrNull(fs, joinPath(root, file));
          if (stat?.isFile && hasCRLF(fs.readFileBytesSync(joinPath(root, file)))) refuse(name);
        }
      }
    }
  }
}
