// Records GNU grep over the generated argument lists: exit status, stdout and stderr (latin1: one
// char a byte). stdin is the file `r`. Under `-r` they are their sorted lines: grep prints
// in directory order. On Linux: `node capture.mjs > linux.json`, then `biome format`; the version is in the file.
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const GREP = process.env.GREP ?? '/usr/bin/grep';
const utf8 = (text) => Buffer.from(text).toString('latin1');
/** latin1 texts. */
const files = {
  r: utf8(
    'ab\naab\nabc abcd\nx*y\n+a\n?a\na{1}\na{\n^a\na$b\n(a)\n[x]\n\n  \nx-foo\ta+b\na|b\nété ÉT\nabab a.b a-b\n9 _z\n😀 a😀\n',
  ),
  m: 'one\nfoo 1\ntwo\nthree\nfour\nfive\nfoo 2\nsix\nfoo 3\nseven\neight\nnine\nten\nfoo 4',
  nul: 'x\0foo\nfoo\nbar\n',
  bad: 'foo\nfoo \xff z\nfoo ok\nbar \xc3\nend\n',
  bom: '\xef\xbb\xbffoo\n',
  greek: utf8('ᾳ ᾼ α\n'),
  crlf: 'foo\r\nbar\r\n',
  e: '',
  pats: 'foo\nTODO\n',
  json: '{"level":"error"}\n {"a":1}\n<p>{{ x }}</p>\n{{x}}\n{}\n{{}}\n[::]:80 a\n',
  // Latin-1: a word beside a letter, and beside a mark.
  caf: 'caf\xe9\ncaf\ncaf \xe9\nx\ny\n\xe9caf\ncaf\ncaf\x92s\n\xa0caf\n',
  open: 'one\ntwo\ncaf\xe9 ok',
  words: utf8('é ab-1x ab\n'),
  'd/a.ts': 'import { foo } from "./b";\nexport const bar = foo(1, 2);\n// TODO: foo\n',
  'd/b.test.ts': 'foo\n',
  'd/sub/c.js': 'function foo() {\n  return "bar";\n}\n',
  'd/node_modules/m/i.ts': 'foo\n',
  'd/.git/config': 'foo\n',
};

const words = (text) => text.split('|').map((form) => form.trim().split(/ +/));
const BRE = String.raw`a|a*b|a\+|a\?b|\(ab\)\+|ab\|x|a\{2\}|a\{1|x*y|*y|\(*y\)|^*|^a|b$|^$|a^|$b|\bab\b|\<a|b\>|\Ba|\w\+|\W|\s|\S\+|[[:alpha:]]\+|[^[:alnum:] ]|[]x]|[^]a]|[a-c]b|[+-]|[.]|a.b|\.|\$|a+b|a|b|(a)|a{1}|{|+|?|\?a|\d|é|[é]|.$|[[:upper:]]|\(a|a\)|[a|[|[^|\(a\|ab\)\(c\|bcd\)|[z-a]|[a-z-9]|[[:foo:]]|a\{2,1\}|a\|`;
const ERE = String.raw`a+b|(ab)+|ab?|a{2}|a{1,2}b|a{,1}b|a{1|a{|a{}|x*y|*y|+|^a|b$|^$|(^a|b$)|\bab\b|\<a\>|\w+|[[:digit:]]+|[^a-z ]+|(a|ab)(c|bcd)|a|b|a\|b|\(a\)|\{1\}|a)|(a|a|b)|()|(|)|[a|x-|😀+|é+|\+|a**|a+?|.*|.{3}|[0-9]{1,3}`;
// A `|` inside a pattern splits the lists above; these need it.
const ALTERNATIONS = ['ab|x', '(a|ab)(c|bcd)', '^a|b$', 'x|', '(|a)b', 'foo|bar|a', '|'];
const split = (text) => [...new Set(text.split('|'))].filter((pattern) => pattern !== '');
const joined = [String.raw`ab\|x`, String.raw`\(a\|ab\)\(c\|bcd\)`, String.raw`x\|`];

const rows = [
  ...[...split(BRE), ...joined].flatMap((p) => [
    ['-n', '-e', p, 'r'],
    ['-o', '-e', p, 'r'],
  ]),
  ...[...split(ERE), ...ALTERNATIONS].flatMap((p) => [
    ['-nE', '-e', p, 'r'],
    ['-oE', '-e', p, 'r'],
  ]),
  ...['ab', 'a', 'foo', 'a.b', 'é', '[a-z]\\+', 'a[^ ]*'].flatMap((p) =>
    ['-w', '-x', '-ow', '-i', '-iw', '-vw', '-F', '-Fx', '-Fi', '-cv'].map((o) => [o, p, 'r']),
  ),
  // Context, counts, lists and their mixes.
  ...words('-A1|-B1|-C1|-2|-1|-12|-A 1 -B2|-C2 -A0|-A0|-nA1|-m2|-m 1 -A2|-m2 -C1|-m0|-m-1|-c|-l|-L')
    .concat(
      words('-q|-v|-vn|-o|-on|-ov|-vc|-h|-H|-Hn|-s|-lc|-Lv|-a|-I|-qv|-oA1|-vA1|-hn|--color=always'),
    )
    .concat(
      words('-n --color=always|-o --color=always|-A1 --color=always|-v --color=always|-ic|-y'),
    )
    .flatMap((o) => [
      [...o, 'foo', 'm'],
      [...o, 'foo', 'm', 'r'],
      [...o, 'foo', 'nul', 'bad', 'm'],
    ]),
  // The words: where options stand, long names, values, errors.
  ...words(
    'foo m -n|foo -n m|-n -- foo m|-e foo -e two m|-e foo m two|-f pats m|-f nope m|-f e m|-vf e m',
  )
    .concat(
      words(
        '--line-number foo m|--ignore-case FOO m|--count foo m|--max-count=2 foo m|--max=2 foo m',
      ),
    )
    .concat(
      words(
        '--after-context=1 foo m|--context 1 foo m|--regexp=foo m|--quiet foo m|--silent foo m',
      ),
    )
    .concat(
      words('--files-with-matches foo m r|--files-without-match foo m r|--only-matching foo m'),
    )
    .concat(
      words('--extended-regexp f+ m|--fixed-strings f+ m|--word-regexp foo m|--invert-match foo m'),
    )
    .concat(
      words('--no-filename foo m r|--with-filename foo m|--no-messages foo nope|--text foo bad'),
    )
    .concat(
      words(
        '--color=never foo m|--color foo m|--colour=auto foo m|--binary-files|--co foo m|--f foo m|--e foo m|--no foo m|--in foo m|--fixed f+ m|--bogus m',
      ),
    )
    .concat(
      words('-j foo m|-A|-A x foo m|-A-1 foo m|-m x foo m|-E -F foo m|-E -E fo+ m|--count=1 foo m'),
    )
    .concat(
      words(
        'foo nope|foo nope m|foo d|foo d m|-s foo nope d m|-q foo nope m|-q foo m nope|foo d/a.ts',
      ),
    )
    .concat(
      words('foo -|a -|a|-c a - m|-l a -|-L zz -|-H a -|foo m m|foo ./m ./d/a.ts|-c foo e|foo e'),
    )
    .concat(
      words(
        '^foo bom|-o foo bom|foo$ crlf|foo.$ crlf|-c foo crlf|z bad|-a z bad|-o foo bad|-c foo bad',
      ),
    ),
  [],
  ['-n'],
  ['', 'm'],
  ['-c', '', 'm'],
  ['-io', 'ᾼ', 'greek'],
  ['-v', '', 'm'],
  ['-o', '', 'm'],
  ['-e', '', '-e', 'x', 'm'],
  ['foo\ntwo', 'm'],
  ['foo', ''],
  ['-u', 'foo', 'm'],
  // No pattern at all: the files are not looked at.
  ...words('-c|-L|-v|-x|-q').map((o) => [...o, '-f', 'e', 'm']),
  ['-c', '-f', 'e', 'nope'],
  ['-qL', '-f', 'e', 'nope'],
  // A `{` that begins no interval.
  ...[
    '^{',
    '^{"level":"error"',
    '{{',
    '^{{',
    '{{x}}',
    'x|^{',
    '^ *{',
    '^{}',
    '^{,',
    '{{}}',
    '^{{}}',
    '({{}})',
    'x{{}}',
    'a^{}',
  ].map((p) => ['-nE', p, 'json']),
  ...['[::]', '[::1]', '[:a:]', '[^:a:]', '[:a-b:]', '[: :]'].map((p) => ['-c', p, 'json']),
  // `\d` is `d` in either case, next to digits too.
  ...['[0-9]\\d', '[59]\\d', '\\d', '[[:digit:]]\\t'].map((p) => ['-ciE', p, 'r', 'm']),
  // A byte that is not UTF-8 is its Latin-1 character for `\b`, no word character for `-w`.
  ...['\\bcaf\\b', 'caf\\b', '\\<caf', '\\Bcaf', 'caf\\>'].flatMap((p) => [
    ['-c', p, 'caf'],
    ['-o', p, 'caf'],
  ]),
  ...words('-w|-ow|-A1|-B1|-C1|-nC1|-A0|-oA1|-vA1|-vB1|-C2').map((o) => [...o, 'caf', 'caf']),
  ['-owE', '\\w+(-[0-9]+)?', 'words'],
  ...words('-nA2|-nC1|-nB1').map((o) => [...o, 'ok', 'open']),
  // Where a match begins: the first place one can, not the first tried.
  ...[
    'a*b|x',
    '\\w+@\\w+|\\w+ \\w+$',
    '(a|ab)+c|bc',
    '\\b\\w+=|=',
    '(^a|b$)',
    '[^ ]+ab\\b',
  ].flatMap((p) => [
    ['-oE', p, 'r', 'words'],
    ['-owE', p, 'r', 'words'],
    ['-E', '--color=always', p, 'r', 'words'],
  ]),
  ...words('-c|-cv|-vl|-L|-m1|-c -m1|-l -m1|-ci|-A1').map((o) => [...o, 'foo', 'nul', 'm', 'nul']),
  // Trees.
  ...words(
    '-r foo|-r foo .|-r foo d|-r foo d/|-r foo ./d|-rn foo d|-R foo d|-rl foo d|-rL foo d|-rc foo d',
  )
    .concat(
      words(
        '-rh foo d|-rH foo m|-r foo m|-r foo d m|-rq foo d|-ro foo d|-rin TODO d|-r zz d|-r foo nope d',
      ),
    )
    .concat(
      words('-rn --include=*.ts foo d|-rn --include *.ts foo .|-rn --include=*.{ts,js} foo d'),
    )
    .concat(
      words(
        '-rl --include=*.ts --include=*.js foo d|-rl --exclude=*.test.ts foo d|-rl --include=*.ts foo m d',
      ),
    )
    .concat(
      words(
        '-rl --include=*.ts --exclude=*.test.ts foo d|-rl --exclude=*.test.ts --include=*.ts foo d',
      ),
    )
    .concat(
      words(
        '-rl --exclude-dir=node_modules foo d|-rl --exclude-dir=node_modules --exclude-dir=.git foo',
      ),
    )
    .concat(
      words(
        '-rl --exclude-dir=.* foo|-rl --exclude-dir=.* foo .|-rl --exclude-dir=d foo d|-rl --exclude-dir=sub/ foo d',
      ),
    )
    .concat(
      words(
        '-rl --exclude-dir=d/sub foo d|-rl --include=[ab]* foo d|-rl --include=[!ab]* foo d|-rl --include=?.ts foo d',
      ),
    )
    .concat(
      words(
        '-rl --include=a* foo d|-rl --include=A* foo d|-rl --exclude=* foo d|--include=*.ts foo m d/a.ts',
      ),
    )
    .concat(
      words(
        '-rl --include=sub/c.js foo d|-rl --include=[[:lower:]].ts foo d|-rl --include=[z-a]* foo d|-rl --include=a\\.ts foo d',
      ),
    ),
];

const top = mkdtempSync(join(tmpdir(), 'grep-'));
const env = { LC_ALL: 'C.UTF-8' };
const run = (argv, stdin = 'ignore') => {
  const stdio = [stdin, 'pipe', 'pipe'];
  const r = spawnSync(GREP, argv, { cwd: top, env, argv0: 'grep', encoding: 'latin1', stdio });
  if (r.error) throw r.error;
  return r;
};
try {
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(top, name)), { recursive: true });
    writeFileSync(join(top, name), Buffer.from(body, 'latin1'));
  }
  const recorded = run(['--version']).stdout.split('\n')[0];
  if (!recorded.includes('GNU grep')) throw new Error(recorded);
  const lines = rows.map((args) => {
    const stdin = openSync(join(top, 'r'), 'r');
    const r = run(args, stdin);
    closeSync(stdin);
    const tree = args.some((word) => /^-[a-zA-Z]*[rR]/.test(word));
    const sorted = (text) => (tree ? text.split('\n').sort().join('\n') : text);
    // C.UTF-8 quotes a name ‘so’; the message itself is what is compared.
    const stderr = sorted(r.stderr)
      .replaceAll(/\xe2\x80[\x98\x99]/g, "'")
      .replaceAll(GREP, 'grep');
    return `    ${JSON.stringify([args, r.status, sorted(r.stdout), stderr])}`;
  });
  process.stdout.write(
    `{\n  "recorded": ${JSON.stringify(recorded)},\n  "files": ${JSON.stringify(files)},\n` +
      `  "rows": [\n${[...new Set(lines)].join(',\n')}\n  ]\n}\n`,
  );
} finally {
  rmSync(top, { recursive: true, force: true });
}
