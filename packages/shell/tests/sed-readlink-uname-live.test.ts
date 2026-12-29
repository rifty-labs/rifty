import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

/** `sed`, `readlink`, `uname` against GNU's own on the same files. */
type Reading = readonly [number, string, string];
const FILES: Readonly<Record<string, string>> = {
  'notes.txt': 'one\nfoo two\nthree\nfoobar\na.b(c)\nfoo two\nlast\n',
  empty: '',
  one: 'aaa bbb\nabcabc\n\nпривет мир\n',
  three: 'aaa bbb\nabcabc\n\nb\n',
  cut: 'no newline',
  two: 'x.y/z\n(a|b)+[c]\n\ta\tb \n',
  'd/f': 'f\n',
};
const LINKS: Readonly<Record<string, string>> = {
  l: 'one',
  ld: 'd',
  chain: 'l',
  gone: 'nowhere',
  far: 'no/where',
  loop: 'loop',
  'd/up': '../one',
};

/** GNU's: Ubuntu 25.10+ keeps it under a prefix next to uutils. */
const gnu = (name: string): string =>
  existsSync(`/usr/bin/gnu${name}`) ? `/usr/bin/gnu${name}` : `/usr/bin/${name}`;
const live =
  process.platform === 'linux' &&
  ['sed', 'readlink', 'uname'].every((name) =>
    spawnSync(gnu(name), ['--version'], { encoding: 'utf8' }).stdout?.includes('GNU'),
  );

describe.runIf(live)('as GNU', () => {
  const root = mkdtempSync(join(tmpdir(), 'rifty-gnu-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const fs = linkView(new MemoryFsSync());
  for (const dir of [root, `${root}/d`]) {
    mkdirSync(dir, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  for (const [name, text] of Object.entries(FILES)) {
    writeFileSync(`${root}/${name}`, text);
    fs.writeFileSync(`${root}/${name}`, new TextEncoder().encode(text));
  }
  for (const [name, target] of Object.entries(LINKS)) {
    symlinkSync(target, `${root}/${name}`);
    fs.symlinkSync(target, `${root}/${name}`);
  }

  /** `line`'s command words are single-quoted text or bare; bash itself runs it with GNU's program. */
  const theirs = (line: string, LC_ALL = 'C'): Reading => {
    const names = ['sed', 'readlink', 'uname'];
    const own = names.map((n) => `${n}() { (exec -a ${n} ${gnu(n)} "$@"); }`).join('; ');
    const env = { PATH: '/usr/bin:/bin', LC_ALL };
    const ran = spawnSync('/bin/bash', ['-c', `${own}\n${line}`], { cwd: root, env });
    return [ran.status!, ran.stdout.toString(), ran.stderr.toString()];
  };
  const ours = async (line: string): Promise<Reading> => {
    const shell = new Shell({ cwd: root, env: {}, fileSystem: fs });
    const ran = await shell.run(line);
    return [ran.exitCode, ran.stdout, ran.stderr];
  };

  it.each([
    "sed -n '1,3p' notes.txt",
    "cat notes.txt | sed '/foo/d'",
    "sed -n '/^foo/p' notes.txt",
    'sed 1d one',
    "sed '/a/s/b/c/' one",
    "sed '2,4!d' notes.txt",
    "sed -n '/two/,/two/p' notes.txt",
    "sed -n '/foo/,/foo/p' notes.txt",
    "sed -n '/two/,3p' notes.txt",
    "sed -n '3,1p' notes.txt",
    "sed -n '3,0p' notes.txt",
    "sed -n '0,/one/p' notes.txt",
    "sed -n '1,/one/p' notes.txt",
    "sed -n '1d;1,1p;1,3p' notes.txt",
    "sed -n '2d;2,/three/p' notes.txt",
    "sed -n '3d;1,3p' notes.txt",
    "sed -n '1d;0,/foo/p' notes.txt",
    "sed -n '/foo/,$p' notes.txt",
    "sed -n '1,2p;4,5p;3,6!p' notes.txt",
    "sed -n '/foo/,/three/p; /two/,/last/!p' notes.txt",
    "sed -n -e '2,4s/foo/version/g' -e '/version/p' notes.txt",
    "sed -n -e '2!s/foo/#/gp' -e '$p' notes.txt",
    "sed -n '2,4!s/^/  /p' notes.txt",
    "sed -nE '/^(one|three)$/p' notes.txt",
    "sed -n '/FOO/I p' notes.txt",
    "sed -n '/x\\.y\\/z/p; /[/]/p' two",
    "sed -n '/[[:digit:]]/!p' one",
    "sed -n '/^$/d; p' one",
    "sed -n '/foo/s//FOO/gp' notes.txt",
    "sed -n '/foo/,//p' notes.txt",
    "sed -n '/foo/p; s/two/two/; //p' notes.txt",
    "sed -n '1p;2q; //p' notes.txt",
    "sed -n '1q; //p' notes.txt",
    "sed '#n\n 1 , 3 ! p # except first three' notes.txt",
    "sed -n '1p\n$p' cut empty one empty",
    "sed -n '$p' cut empty missing empty",
    "sed -n '$p' cut d empty one d",
    "sed -n '1,$p' cut empty one cut",
    "sed -ns '1p;$p' cut empty one cut",
    "sed --separate -n '2,3p' one notes.txt",
    "sed -sn '/foo/,/b/p' notes.txt one",
    "sed -n '/foo/,/b/p' notes.txt one",
    "sed -sn '0,/a/p' one three cut",
    "printf 'zero\\nfoo' | sed -n '2,4p;$p' cut - one -",
    "printf 'zero\\nfoo' | sed -sn '1p;$p' cut - one -",
    "printf 'one\\ntwo\\nthree' | sed '2q'",
    "sed '1q' one missing",
    "sed '1q' cut missing",
    "sed -n 'p;q' cut",
    "sed -n '1p;2d' cut one",
    "sed '/foo/!q7' notes.txt",
    "sed '2q 300' notes.txt missing",
    "sed -n '3p;3q 12' notes.txt",
    "sed 'q 7' missing one",
    "sed -n '$p;q' one missing",
    "sed -n '$p;q' cut missing",
    "sed -n '1p;1q;$p' cut missing",
    "sed 'q12345678901234567890' one",
    "sed 'q99999999999999999999999' one",
    "sed -n '1f' one",
    "sed -n '1I' one",
    "sed -n '1,2q' one",
    "sed -n '0p' one",
    "sed -n '0,2p' one",
    "sed -n '2,' one",
    "sed -n '1, p' one",
    "sed '1!!p' one",
    "sed -e 'p' -e '1!' one",
    "sed '2' one",
    "sed '2p 3d' one",
    "sed '1q -1' one",
    "sed '/привет/pp' one",
    "sed '/a' one",
    "sed '/[/p' one",
    "sed -E '/(/p' one",
    "sed '/[z-a]/p' one",
    "sed '/x/#hi' one",
    "sed -n '//p' one",
    "sed -e '1d' -e 's//y/' one",
    "sed -n '//Ip' one",
    "sed -n '//p' empty",
    "sed -n '\\,foo,p' notes.txt",
    "sed 'q18446744073709551616' one",
    'sed q99999999999999999999998 one',
    // A redirected file goes on for the next command where sed left it.
    '{ sed 1q; sed 1q; } < notes.txt',
    '{ sed 1q; read x; echo "$x"; sed -n 1p; } < notes.txt',
    "{ sed -n '$p;1q'; sed 1q; } < notes.txt",
    "{ sed '1q' - missing; sed 2q; } < notes.txt",
    '{ sed 1q cut; sed 1q; } < notes.txt',
    '{ sed -n 1p; sed 1q; } < notes.txt',
    '{ timeout 5 sed 1q; sed 1q; } < notes.txt',
    "{ timeout 5 sh -c 'sed 1q'; sed 1q; } < notes.txt",
    "{ sed -n '//p'; sed 1q; } < notes.txt",
    "sed '#nope\np' cut",
    // Basic syntax: `\+` and `\?` may follow a repeat, `*` and `\{` may not.
    ...['*', '\\+', '\\?', '\\{1\\}'].flatMap((first) =>
      ['*', '\\+', '\\?', '\\{1\\}'].map((next) => `sed -n '/a${first}${next}/p' one two`),
    ),
    ...['**', '***', '\\(**\\)', '^**', '\\(a*\\)*', 'a^\\{2\\}', '^^\\{1\\}', 'a*b*'].map(
      (re) => `sed -n '/${re}/p' one two`,
    ),
    "sed '/\\/**/,/*\\//d' two",
    "sed -nE '/foo)/p' one",
    "sed -nE '/a)/I d' one",
    "sed -nE '/a/,/b)/d' one",
    "sed -E 's/a)/b/g; p' one",
    ...['*', 'a|*b', '(+a)', '^*', '$?', '\\b*', '{', '^{', '{1}', 'x|{1}'].map(
      (re) => `sed -nE '/${re}/p' one`,
    ),
    ...['a{', 'a{1', 'a{x', 'a{}', 'a{x}', '^ {', '\\${V}', 'a*{', 'a{1}{'].map(
      (re) => `sed -nE '/${re}/p' one`,
    ),
    ...['\\{', '[{]', 'a**', '()*', 'a{,2}', 'a{1}{2}', '\\(', '[)]', 'a{,}'].map(
      (re) => `sed -nE '/${re}/p' one two`,
    ),
    ...['*', '\\(*a\\)', '\\+a', '^*', 'a{', 'a)', '\\{', '\\{1\\}', '^\\{1\\}'].map(
      (re) => `sed -n '/${re}/p' one two`,
    ),
    "sed -E 's/*/x/' one",
    "sed -E 's/x {/y/' one",
    "sed -n '/[]/p' one",
    "sed 's/[^]/x/' one",
    "sed -n '/[]]/p; /[^]b]/p' one two",
    "sed -n '/[:space:]/p' one",
    "sed 's/[:digit:]/x/' one",
    // The pnpm and npm launchers' line.
    `basedir=$(dirname "$(echo '/a\\b\\c' | sed -e 's,\\\\,/,g')"); echo "$basedir"`,
    'sed s/a/X/ one',
    'sed s/a/X/g one cut',
    'sed s/a/X/2 one',
    'sed s/a/X/2g one',
    'sed s/b/X/3p one',
    'sed -n s/b/X/p one',
    'sed -n s/b/X/gp one two',
    'sed s/B/X/I one',
    "sed 's/b/[&]/g; s/a/\\&/' one",
    "sed 's/b*/x/g' three",
    "sed 's/b*/x/2' three",
    "sed 's/$/!/' one cut",
    "sed 's/^/> /' one cut",
    "sed 's/п/П/g' one",
    "sed 's|/|\\||' two",
    "sed 's|x|a\\|b|' two",
    "sed 's.x\\.y._.' two",
    // Its backslash gone, the delimiter is what it is to the expression.
    "echo abc | sed -E 's|a\\|b|x|g'",
    "echo 1.2.3 | sed 's.\\..-.g'",
    "echo a+b aab | sed 's+a\\+b+x+g'",
    "echo a+b aab | sed -E 's+a\\+b+x+g'",
    "echo 'a*b aab' | sed 's*a\\*b*x*g'",
    "echo 'a$ a' | sed 's$a\\$$x$'",
    "echo '^a' | sed 's^\\^a^x^'",
    "echo 'a^b' | sed 's^a\\^b^x^'",
    "echo 'a?b b' | sed -E 's?a\\?b?x?g'",
    "echo 'a{2} aa' | sed -E 's{a\\{2}{x{g'",
    "echo 'a]' | sed 's]a\\]]x]'",
    "echo 'a(b' | sed 's(a\\(b(x('",
    "echo 'a)b' | sed -E 's)a\\)b)x)'; echo $?",
    "echo 'a(b' | sed -E 's(a\\(b(x('; echo $?",
    "echo '[a' | sed 's[\\[a[x['; echo $?",
    "sed -E 's/\\(a\\|b\\)\\+/_/' two",
    "sed 's/(a|b)+/_/' two",
    "sed -E 's/(b|c)+/_/g' one",
    "sed -r 's/a{2}/_/' one",
    "sed 's/[[:space:]]*$//' two",
    "sed 's/[]c[]/_/g' two",
    "sed 's/[/]/_/' two",
    "sed 's/\\t/TAB/g' two",
    "sed 's/x/\\t|\\n/' two",
    "sed -e s/a/1/ -e 's/1/2/g' one",
    "sed 's/a/1/ # note' one",
    "sed 's/a/1/;;s/b/2/' one",
    "sed -s 's/a/1/' one cut two",
    "sed 's/n/N/' cut one",
    "printf 'q\\nw' | sed s/w/W/",
    "printf 'q\\n' | sed s/q/Q/ - cut",
    'sed s/a/b/ missing one; echo $?',
    'sed s/a/b/ d; echo $?',
    'sed s/a/b/ missing/x; echo $?',
    'sed s/a; echo $?',
    'sed s/a/b; echo $?',
    'sed s/a/b/q; echo $?',
    'sed s/a/b/gg one; echo $?',
    'sed s/a/b/0 one; echo $?',
    'sed -e s/a/b/ -e s/x one; echo $?',
    "sed 's/\\(a/b/' one; echo $?",
    "sed -E 's/a)/b/' one; echo $?",
    "sed 's/[a/b/' one; echo $?",
    "sed 's/a)/b/; s/a(/b/' two; echo $?",
    "sed -E 's/(a)|b)/_/' two; echo $?",
    "sed 's/a*/x/3' three",
    "sed 's/a*b/x/g' one",
    "sed -E 's/(b|)/<&>/g' three",
  ])('%s', async (line) => {
    expect(await ours(line)).toEqual(theirs(line, 'C.UTF-8'));
  });

  it('keeps the bytes of a line that is not UTF-8', async () => {
    const bytes = Uint8Array.from([0x41, 0xff, 13, 10, 10, 0xc3, 0xa9, 0, 10, 0xff, 10, 0, 0xc3]);
    writeFileSync(`${root}/raw`, bytes);
    fs.writeFileSync(`${root}/raw`, bytes);
    const script = "sed -n '1p;3,$s/$/!/p' raw > out";
    expect(await ours(script)).toEqual(theirs(script, 'C.UTF-8'));
    expect(Buffer.from(fs.readFileBytesSync(`${root}/out`))).toEqual(readFileSync(`${root}/out`));
  });

  // Declared: an empty match is put between a character's bytes by GNU 4.9, a character on by rifty.
  it('an empty match before a wide character', async () => {
    expect(theirs("printf п | sed 's/b*/x/g' | od -An -c", 'C.UTF-8')[1]).toBe(
      '   x 320   x 277   x\n',
    );
    expect(await ours("printf п | sed 's/b*/x/g'")).toEqual([0, 'xпx', '']);
  });

  const names = 'one l ld chain gone far loop d/up missing missing/x one/ ld/ ld/.. d/up/.. ./l';
  it.each([
    ...['', '-f ', '-e ', '-m '].map((mode) => `readlink ${mode}-v ${names}`),
    'readlink l',
    'readlink one; echo $?',
    'readlink -n l; echo .',
    'readlink -n l ld; echo .',
    'readlink -fz l ld | od -c',
    'readlink -f "$PWD/l" ""; echo $?',
    'readlink; echo $?',
    'readlink -k l; echo $?',
    'readlink --canonicalize ld/up',
    'readlink -- l',
    'dirname "$(readlink -f d/up)"',
    'readlink -m far/x loop/x gone/../a one/x d/up/x ld/../ld/q',
  ])('%s', async (line) => {
    if (line.includes('od -c')) {
      const own = execFileSync(gnu('readlink'), ['-fz', 'l', 'ld'], { cwd: root });
      expect((await ours('readlink -fz l ld'))[1]).toBe(own.toString());
      return;
    }
    expect(await ours(line)).toEqual(theirs(line));
  });

  it.each([
    'uname',
    'uname -s',
    'uname -o',
    'uname -so',
    'uname -o -s',
    'uname --kernel-name',
    'uname x; echo $?',
    'uname -y; echo $?',
    'case "$(uname)" in *CYGWIN*|*MINGW*|*MSYS*) echo win;; *) echo unix;; esac',
  ])('%s', async (line) => {
    expect(await ours(line)).toEqual(theirs(line));
  });

  // GNU's line, this machine's names in the places of the host's.
  it.each(['-a', '--all', '-sr', '-mn', '-v', '-p', '-i', '-ao', '--machine --nodename'])(
    'uname %s',
    async (options) => {
      const named = (letter: string) => theirs(`uname ${letter}`)[1].trim();
      const names = { '-n': 'rifty', '-r': '0.0.0', '-v': 'rifty 0.0.0', '-m': 'wasm32' };
      let [, line] = theirs(`uname ${options}`);
      // The version first: it can hold the others.
      for (const letter of ['-v', '-r', '-n', '-m'] as const)
        line = line.replaceAll(named(letter), `<${letter}>`);
      for (const [letter, name] of Object.entries(names))
        line = line.replaceAll(`<${letter}>`, name);
      expect(await ours(`uname ${options}`)).toEqual([0, line, '']);
    },
  );
});

it("a program's path and a link that grows without end", async () => {
  const fs = linkView(new MemoryFsSync());
  fs.symlinkSync('cycle/child', '/cycle');
  const run = async (line: string) => {
    const { exitCode, stdout, stderr } = await new Shell({ cwd: '/', fileSystem: fs }).run(line);
    return [exitCode, stdout, stderr];
  };
  expect(await run('readlink -f /usr/bin/sed; readlink -f /bin')).toEqual([
    0,
    '/usr/bin/sed\n/bin\n',
    '',
  ]);
  expect(await run('readlink -e /usr/bin/sed /bin/node.no /usr/bin /bin/sh/; echo $?')).toEqual([
    0,
    '/usr/bin/sed\n/usr/bin\n1\n',
    '',
  ]);
  expect((await run('readlink -f /bin/sh/'))[0]).toBe(1);
  expect(await run('realpath -m cycle')).toEqual([
    1,
    '',
    'realpath: cycle: Too many levels of symbolic links\n',
  ]);
});

describe('what rifty lacks is refused by name', () => {
  it.each([
    ["sed '1~2p' f", 'shell.sed.address'],
    ["sed '1,+2d' f", 'shell.sed.address'],
    ["sed '/foo/Mp' f", 'shell.sed.address-M'],
    ["sed '1,2{p;d;}' f", 'shell.sed.command'],
    ['sed 1z f', 'shell.sed.command'],
    ["sed '/a/y/b/c/' f", 'shell.sed.command'],
    ["sed 's/\\(a\\)/\\1/' f", 'shell.sed.back-reference'],
    ["sed 's/a/\\U&/' f", 'shell.sed.case-conversion'],
    ["sed 's/a/b/w o' f", 'shell.sed.s-w'],
    ['sed -i --follow-symlinks s/a/b/ f', 'shell.sed.--follow-symlinks'],
    ["sed 's/[\\x61]//' f", 'shell.sed.character-escape'],
    ['uname --version', 'shell.uname.--version'],
    ['readlink --help', 'shell.readlink.--help'],
  ])('%s', async (line, feature) => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/f': 'a\n' });
    const ran = await new Shell({ cwd: '/', fileSystem: fs }).run(line);
    expect([ran.exitCode, ran.stdout]).toEqual([1, '']);
    expect(ran.stderr).toContain(feature);
    expect(new TextDecoder().decode(fs.readFileBytesSync('/f'))).toBe('a\n');
  });
});
