import { configBoolean, type makeGit, readPathPattern } from '@riftydev/git';
import { joinPath } from '@riftydev/vfs/internal';
import { type commandFileSystem, lstatOrNull } from './_shared.ts';

/**
 * The settings of `.gitattributes` for each of `paths`, the last word last. `indexed`: the names of the
 * index, where git reads a file that is not on the disk. What rifty does not read goes to `refuse`.
 */
export async function attributesOf(
  g: ReturnType<typeof makeGit>,
  fs: ReturnType<typeof commandFileSystem>,
  root: string,
  paths: Iterable<string>,
  indexed: ReadonlySet<string>,
  refuse: (why: string) => never,
): Promise<Map<string, string[]>> {
  const settings = new Map([...paths].map((path): [string, string[]] => [path, []]));
  const dirs = new Set(['']);
  for (const path of settings.keys())
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1))
      dirs.add(path.slice(0, i + 1));
  const ignoreCase = configBoolean((await g.getConfig('core.ignorecase', 'true')) ?? 'false');
  const fold = (path: string) => (ignoreCase ? path.toLowerCase() : path);
  const rules = [...dirs].map((dir): [string, string] => [dir, `${dir}.gitattributes`]);
  for (const [dir, name] of [...rules, ['', '.git/info/attributes'] as const]) {
    const path = joinPath(root, name);
    const stat = lstatOrNull(fs, path);
    if (!stat && !indexed.has(name)) continue;
    if (!stat || stat.isSymbolicLink || stat.isDirectory) refuse(name);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileBytesSync(path));
    for (const line of text.split('\n')) {
      const rule = line.trim();
      if (!rule || rule.startsWith('#')) continue;
      const [pattern = '', ...words] = rule.split(/\s+/);
      if (pattern.startsWith('[attr]') || /["\\]/.test(pattern)) refuse(name);
      const match = readPathPattern(fold(pattern.replace(/^\//, '')), '', true);
      for (const [file, found] of settings) {
        if (!file.startsWith(dir)) continue;
        const from = pattern.includes('/') ? dir.length : file.lastIndexOf('/') + 1;
        if (match(fold(file.slice(from)))) found.push(...words);
      }
    }
  }
  return settings;
}
