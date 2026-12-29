import { attributePattern, configBoolean, type makeGit } from '@riftydev/git';
import { basename, joinPath } from '@riftydev/vfs/internal';
import { unquote } from './_git-patch.ts';
import { type commandFileSystem, lstatOrNull } from './_shared.ts';

/** `name`: true, `-name`: false, `name=value`: the value. */
export type Attributes = ReadonlyMap<string, string | boolean>;

type Word = [name: string, value: string | boolean | undefined];
interface Rules {
  macros: Map<string, Word[]>;
  /** The strongest is the last. */
  lines: { dir: string; matches: (path: string) => boolean; words: Word[] }[];
}

function readWord(word: string): Word | undefined {
  const [, sign, name = '', value] = /^([-!]?)([\w.][-\w.]*)(?:=(.*))?$/.exec(word) ?? [];
  if (!name) return undefined;
  return [name, sign === '-' ? false : sign === '!' ? undefined : (value ?? true)];
}

/** gitattributes(5): the patterns of gitignore, but none that begins with `!` or ends with `/`. */
function readRules(rules: Rules, text: string, dir: string, macros: boolean, fold: boolean): void {
  for (const line of text.replace(/^\ufeff/, '').split('\n')) {
    const [, quoted, bare = '', rest = ''] =
      /^[ \t\r]*(?:("(?:[^"\\]|\\.)*")(?=[ \t\r]|$)|([^ \t\r]+))(.*)$/s.exec(line) ?? [];
    if (!quoted && (!bare || bare.startsWith('#'))) continue;
    const words = rest
      .split(/[ \t\r]+/)
      .filter((word) => word !== '')
      .map(readWord);
    if (words.includes(undefined)) continue;
    const macro = /^\[attr\](.*)$/.exec(bare)?.[1];
    if (macro !== undefined) {
      const name = macro || words.shift()?.[0];
      if (macros && name) rules.macros.set(name, words as Word[]);
      continue;
    }
    const pattern = quoted ? unquote(quoted) : bare;
    if (pattern.startsWith('!') || pattern.endsWith('/')) continue;
    const matches = attributePattern(pattern, dir, fold);
    if (matches) rules.lines.push({ dir, matches, words: words as Word[] });
  }
}

/**
 * What `.gitattributes` and `.git/info/attributes` say of each path. `instead` gives the text of some of
 * those files in place of the one on the disk; git takes a file that is not there from the index.
 */
export async function attributesOf(
  g: ReturnType<typeof makeGit>,
  fs: ReturnType<typeof commandFileSystem>,
  root: string,
  paths: readonly string[],
  instead: ReadonlyMap<string, Uint8Array | undefined> = new Map(),
): Promise<Map<string, Attributes>> {
  const dirs = new Set(['']);
  for (const path of paths)
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1))
      dirs.add(path.slice(0, i + 1));
  const fold = configBoolean((await g.getConfig('core.ignorecase', 'true')) ?? 'false') === true;
  const texts = new Map(instead);
  const names = [...dirs].map((dir) => `${dir}.gitattributes`);
  const gone = names.filter((name) => !texts.has(name) && !lstatOrNull(fs, joinPath(root, name)));
  if (gone.length)
    for (const { filepath, before } of await g.worktreeChanges(gone))
      if (basename(filepath) === '.gitattributes') texts.set(filepath, before?.bytes);
  const rules: Rules = {
    macros: new Map([['binary', ['diff', 'merge', 'text'].map((name): Word => [name, false])]]),
    lines: [],
  };
  for (const name of [...names, '.git/info/attributes']) {
    const path = joinPath(root, name);
    // git reads through no link here.
    if (!texts.has(name) && lstatOrNull(fs, path)?.isFile)
      texts.set(name, fs.readFileBytesSync(path));
    const dir = name.startsWith('.git/') ? '' : name.slice(0, -'.gitattributes'.length);
    readRules(rules, new TextDecoder().decode(texts.get(name)), dir, dir === '', fold);
  }
  rules.lines.reverse();
  return new Map(
    paths.map((path) => {
      const found = new Map<string, string | boolean | undefined>();
      // From the strongest: the first word on an attribute stands, also `!name`.
      const take = (words: readonly Word[]) => {
        for (const [name, value] of words.toReversed()) {
          if (found.has(name)) continue;
          found.set(name, value);
          if (value === true) take(rules.macros.get(name) ?? []);
        }
      };
      for (const { dir, matches, words } of rules.lines)
        if (path.startsWith(dir) && matches(path)) take(words);
      return [path, new Map([...found].filter(([, value]) => value !== undefined))] as [
        string,
        Attributes,
      ];
    }),
  );
}
