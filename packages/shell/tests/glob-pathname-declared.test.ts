/**
 * Pathname expansion (glob) parity table: which directory a pattern is expanded in and how its
 * matches are spelled, against GNU bash 5.2 / coreutils 9.4 recorded in an isolated
 * `unshare -Urm` pure tmpfs chroot (`fixtures/glob-pathname/linux.json`, `capture.mjs`).
 *
 * Locale contract (declared): matching and collation by Unicode code point as `LC_ALL=C.UTF-8`
 * (used for cells with non-ASCII names); message quoting as `LC_ALL=C` (used for ASCII cells).
 *
 * Cells outside this single-segment directory/spelling class (multi-segment globs, redirect target
 * globs, pre-existing consumer trailing-slash `mv`/`cp` gaps) are declared with rifty's row and
 * their backlog owner: pinned both ways so a fix reds its row. Escaped and partially quoted words
 * assert GNU bash's answer directly (per-character quote provenance is part of this PR).
 *
 *   /a "a"  /ab "ab"  /1 "1"  /.dot "dot"  /rd/r "r"  /rld -> /rd  /rlf -> /a
 *   /t/d/g "g"  /t/d/.dh "dh"  /t/d/sub/s "s"  /t/f "f"  /t/foo "foo"  /t/.h "h"
 *   /t/l -> f  /t/ld -> d  /t/dangling -> nope  /t/loop -> loop
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import {
  Shell,
  createShellCompleter,
  shellLineHighlightSpans,
  validateShellInput,
} from '../src/index.ts';

interface Row {
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly tree: string;
}

interface Cell extends Row {
  readonly changed?: readonly string[];
  readonly id?: string;
  readonly command: string;
  readonly extra?: ReadonlyArray<readonly [string, string]>;
  readonly customTree?: boolean;
  readonly files?: ReadonlyArray<readonly [string, string]>;
}

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/glob-pathname/linux.json', import.meta.url), 'utf8'),
) as { readonly cells: readonly Cell[] };

const enc = new TextEncoder();
const dec = new TextDecoder();

function seedTree(): MemoryFsSync {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/a', enc.encode('a'));
  fs.writeFileSync('/ab', enc.encode('ab'));
  fs.writeFileSync('/1', enc.encode('1'));
  fs.writeFileSync('/.dot', enc.encode('dot'));
  fs.mkdirSync('/rd', { recursive: true });
  fs.writeFileSync('/rd/r', enc.encode('r'));
  fs.symlinkSync('/rd', '/rld');
  fs.symlinkSync('/a', '/rlf');
  fs.mkdirSync('/t/d/sub', { recursive: true });
  fs.writeFileSync('/t/d/g', enc.encode('g'));
  fs.writeFileSync('/t/d/.dh', enc.encode('dh'));
  fs.writeFileSync('/t/d/sub/s', enc.encode('s'));
  fs.writeFileSync('/t/f', enc.encode('f'));
  fs.writeFileSync('/t/foo', enc.encode('foo'));
  fs.symlinkSync('f', '/t/l');
  fs.symlinkSync('d', '/t/ld');
  fs.symlinkSync('nope', '/t/dangling');
  fs.symlinkSync('loop', '/t/loop');
  fs.writeFileSync('/t/.h', enc.encode('h'));
  return fs;
}

function entries(fs: MemoryFsSync): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (p: string, n: string): void => {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink) {
      out.set(n, `${n}@${fs.readlinkSync(p)}`);
      return;
    }
    if (!st.isDirectory) {
      out.set(n, `${n}=${JSON.stringify(dec.decode(fs.readFileBytesSync(p)))}`);
      return;
    }
    out.set(n, `${n}/`);
    for (const c of fs
      .readdirSync(p)
      .map((e) => e.name)
      .sort()) {
      walk(p === '/' ? `/${c}` : `${p}/${c}`, `${n}/${c}`);
    }
  };
  for (const c of fs
    .readdirSync('/')
    .map((e) => e.name)
    .sort()) {
    walk(`/${c}`, c);
  }
  return out;
}

function seedForCell(cell: Cell): MemoryFsSync {
  const fs = cell.customTree ? new MemoryFsSync() : seedTree();
  if (cell.customTree) fs.mkdirSync('/t', { recursive: true });
  for (const [path, content] of cell.files ?? cell.extra ?? []) {
    const dir = path.slice(0, path.lastIndexOf('/')) || '/';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path, enc.encode(content));
  }
  return fs;
}

function cellKey(cell: Cell): string {
  return cell.id ?? cell.command;
}

function dumpTree(fs: MemoryFsSync): string {
  return [...entries(fs).values()].join(' ');
}

const TREE = dumpTree(seedTree());
const ok = (stdout: string, tree = TREE): Row => ({ exit: 0, stdout, stderr: '', tree });

const MULTI_SEGMENT =
  'multi-segment globs (metacharacters in a non-final path segment) pass through literally (backlog shell/glob-expansion)';
const MULTI_SEGMENT_LITERAL_STAR =
  "multi-segment glob with a directory literally named '*' passes through literally (backlog shell/glob-expansion; bash-equal on main by accident; head keeps what bash removes)";
const REDIRECT_GLOB =
  'redirect targets bypass glob expansion and bash ambiguous-redirect checks (backlog shell/redirect-target-glob-and-quote-handling)';
const DATA_LOSS_REDIRECT =
  'DATA-LOSS: redirect target bypasses glob expansion and ambiguous-redirect check, overwriting a literal file bash keeps (backlog shell/redirect-target-glob-and-quote-handling)';
const DATA_LOSS_TRAILING_SLASH =
  'DATA-LOSS: consumer drops trailing-slash directory demand on a regular file, moving/overwriting where bash errors Not a directory (backlog vfs/one-path-walk-for-consumers)';

const DATA_LOSS_EXCLUDED: Record<string, readonly string[]> = {
  'data-loss-redirect: echo hi > *': ['t/*'],
  'data-loss-mv-slashed: mv \\*/ dest/': ['t/*', 't/dest/*'],
  'data-loss-cp-slashed: cp -r \\*/ dest/': ['t/dest/*'],
};

const DECLARED: Record<string, { readonly why: string; readonly row: Row }> = {
  'rm -rf l*/': {
    why: 'rm keeps the directory link and its contents (backlog vfs/one-path-walk-for-consumers)',
    row: ok(''),
  },
  // Multi-segment globs (backlog shell/glob-expansion)
  "printf '[%s]\\n' */*": { why: MULTI_SEGMENT, row: ok('[*/*]\n') },
  "printf '[%s]\\n' /*/*": { why: MULTI_SEGMENT, row: ok('[/*/*]\n') },
  "printf '[%s]\\n' /t/*/*": { why: MULTI_SEGMENT, row: ok('[/t/*/*]\n') },
  "printf '[%s]\\n' */g": { why: MULTI_SEGMENT, row: ok('[*/g]\n') },
  "literal-star-dir: printf '[%s]\\n' */*": {
    why: MULTI_SEGMENT_LITERAL_STAR,
    row: ok('[*/*]\n', 't/ t/*/ t/*/one="KEEP"'),
  },
  'literal-star-dir: rm -rf */*': {
    why: MULTI_SEGMENT_LITERAL_STAR,
    row: ok('', 't/ t/*/ t/*/one="KEEP"'),
  },

  // Redirect target globs (backlog shell/redirect-target-glob-and-quote-handling)
  'echo hi > /t/f*o': {
    why: REDIRECT_GLOB,
    row: ok(
      '',
      '.dot="dot" 1="1" a="a" ab="ab" rd/ rd/r="r" rld@/rd rlf@/a t/ t/.h="h" t/d/ t/d/.dh="dh" t/d/g="g" t/d/sub/ t/d/sub/s="s" t/dangling@nope t/f="f" t/f*o="hi\\n" t/foo="foo" t/l@f t/ld@d t/loop@loop',
    ),
  },
  'echo hi > /t/f*': {
    why: REDIRECT_GLOB,
    row: ok(
      '',
      '.dot="dot" 1="1" a="a" ab="ab" rd/ rd/r="r" rld@/rd rlf@/a t/ t/.h="h" t/d/ t/d/.dh="dh" t/d/g="g" t/d/sub/ t/d/sub/s="s" t/dangling@nope t/f="f" t/f*="hi\\n" t/foo="foo" t/l@f t/ld@d t/loop@loop',
    ),
  },
  'echo hi > /*': {
    why: REDIRECT_GLOB,
    row: ok(
      '',
      '*="hi\\n" .dot="dot" 1="1" a="a" ab="ab" rd/ rd/r="r" rld@/rd rlf@/a t/ t/.h="h" t/d/ t/d/.dh="dh" t/d/g="g" t/d/sub/ t/d/sub/s="s" t/dangling@nope t/f="f" t/foo="foo" t/l@f t/ld@d t/loop@loop',
    ),
  },
  'echo hi > /a?': {
    why: REDIRECT_GLOB,
    row: ok(
      '',
      '.dot="dot" 1="1" a="a" a?="hi\\n" ab="ab" rd/ rd/r="r" rld@/rd rlf@/a t/ t/.h="h" t/d/ t/d/.dh="dh" t/d/g="g" t/d/sub/ t/d/sub/s="s" t/dangling@nope t/f="f" t/foo="foo" t/l@f t/ld@d t/loop@loop',
    ),
  },
  'cat < /t/f*o': {
    why: REDIRECT_GLOB,
    row: { exit: 1, stdout: '', stderr: 'cat: /t/f*o: No such file or directory\n', tree: TREE },
  },
  'cat < /t/f*': {
    why: REDIRECT_GLOB,
    row: { exit: 1, stdout: '', stderr: 'cat: /t/f*: No such file or directory\n', tree: TREE },
  },

  // Pre-existing DATA-LOSS rows outside this PR (also listed in DATA_LOSS_EXCLUDED)
  'data-loss-redirect: echo hi > *': {
    why: DATA_LOSS_REDIRECT,
    row: ok('', 't/ t/*="hi\\n" t/a="A" t/dest/ t/dest/*="OLD" t/dest/keep="D"'),
  },
  'data-loss-mv-slashed: mv \\*/ dest/': {
    why: DATA_LOSS_TRAILING_SLASH,
    row: ok('', 't/ t/a="A" t/dest/ t/dest/*="KEEP" t/dest/keep="D"'),
  },
  'data-loss-cp-slashed: cp -r \\*/ dest/': {
    why: DATA_LOSS_TRAILING_SLASH,
    row: ok('', 't/ t/*="KEEP" t/a="A" t/dest/ t/dest/*="KEEP" t/dest/keep="D"'),
  },
};

describe('glob pathname expansion: rifty as GNU bash 5.2 / coreutils 9.4, or declared', () => {
  for (const cell of fixture.cells) {
    const key = cellKey(cell);
    it(key, async () => {
      const fs = seedForCell(cell);
      const got = await new Shell({ cwd: '/t', fileSystem: fs }).run(cell.command);
      const row: Row = {
        exit: got.exitCode,
        stdout: got.stdout,
        stderr: got.stderr,
        tree: dumpTree(fs),
      };
      const gnu: Row = {
        exit: cell.exit,
        stdout: cell.stdout,
        stderr: cell.stderr,
        tree: cell.tree,
      };
      const pin = DECLARED[key];
      if (pin === undefined) {
        expect(row).toEqual(gnu);
        return;
      }
      expect(row).toEqual(pin.row);
      // Still not GNU's answer: else the declaration is stale.
      expect(row).not.toEqual(gnu);
    });
  }

  it('every cell: entries rifty removes, moves, or overwrites are a subset of bash (bar explicit DATA-LOSS exclusions)', async () => {
    const violations: Array<{ readonly cell: string; readonly extraChanged: string[] }> = [];
    const seenExcluded = new Set<string>();
    for (const cell of fixture.cells) {
      const key = cellKey(cell);
      const fs = seedForCell(cell);
      const before = entries(fs);
      await new Shell({ cwd: '/t', fileSystem: fs }).run(cell.command);
      const afterRifty = entries(fs);
      const changedByBash = new Set(cell.changed);
      const extraChanged = [...before.entries()]
        .filter(([p, prev]) => afterRifty.get(p) !== prev && !changedByBash.has(p))
        .map(([p]) => p);
      if (key in DATA_LOSS_EXCLUDED) {
        seenExcluded.add(key);
        // Pinned both ways: if the backlog owner fixes a DATA-LOSS row, this fails so it is removed.
        expect(extraChanged, key).toEqual(DATA_LOSS_EXCLUDED[key]);
        continue;
      }
      if (extraChanged.length > 0) {
        violations.push({ cell: key, extraChanged });
      }
    }
    expect([...seenExcluded].sort()).toEqual(Object.keys(DATA_LOSS_EXCLUDED).sort());
    expect(violations).toEqual([]);
  });

  it('export remains a loud shell.builtin refusal when command position (including after valid assignment)', async () => {
    for (const command of ["export 'X'=1", 'export X=1', 'X="1" export']) {
      const sh = new Shell({ cwd: '/t', fileSystem: seedTree() });
      await expect(sh.run(command)).rejects.toThrow(NotImplementedError);
    }
  });
});

describe('globs requiring field splitting', () => {
  const error = 'Not implemented: shell.word-splitting ("pa b*": quote the variable)';
  for (const command of [
    'rm -f "p"$X*',
    'mv "p"$X* dest',
    'echo hi > "p"$X*',
    'rm pa < "p"$X*',
    'echo "p"$X* > pa',
    'rm pa | echo "p"$X*',
    'echo hi > pa | cat | echo "p"$X*',
    'rm -f "p"$X* &',
  ]) {
    it(`refuses before dispatch or writes: ${command}`, async () => {
      const fs = new MemoryFsSync();
      fs.loadFixture({ '/t/pa': 'a', '/t/b1': 'b', '/t/pa b1': 'KEEP', '/t/pa b*': 'KEEP' });
      const before = entries(fs);
      const sh = new Shell({ cwd: '/t', fileSystem: fs });
      const result = sh.run(`X='a b'; ${command}`);
      await expect(result).rejects.toThrow(NotImplementedError);
      await expect(result).rejects.toThrow(error);
      expect(entries(fs)).toEqual(before);
    });
  }

  for (const [line, code] of [
    ['true || echo "p"$X*', 0],
    ['false && rm "p"$X*', 1],
    ['true || echo "p"$X* &', 0],
  ] as const) {
    it(`leaves skipped pipelines unchecked: ${line}`, async () => {
      const sh = new Shell({ fileSystem: new MemoryFsSync(), env: { X: 'a b' } });
      expect(await sh.run(line)).toMatchObject({ exitCode: code, stdout: '', stderr: '' });
    });
  }

  it('keeps earlier effects and rejects a job before announcing it', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/t/pa': 'KEEP' });
    const sh = new Shell({ cwd: '/t', fileSystem: fs });
    const chunks: string[] = [];
    await expect(
      sh.run(`X='a b'; echo done > out && rm pa "p"$X* &`, {
        onChunk: (c) => chunks.push(c),
      }),
    ).rejects.toThrow(error);
    expect(chunks).toEqual([]);
    expect(dec.decode(fs.readFileBytesSync('/t/out'))).toBe('done\n');
    expect(dec.decode(fs.readFileBytesSync('/t/pa'))).toBe('KEEP');
  });

  it('checks the current expansion, excluding assignment prefixes and completed commands', async () => {
    const sh = new Shell({ fileSystem: new MemoryFsSync(), env: { X: 'a b' } });
    expect((await sh.run(`X=a; echo $X*; X='a b'; echo ok | Y=$X* cat`)).stdout).toBe('a*\nok\n');
    await expect(sh.run('echo Y=$X*')).rejects.toThrow('shell.word-splitting');
  });

  it('treats brackets on different sides of a slash as ordinary text', async () => {
    const sh = new Shell({ fileSystem: new MemoryFsSync(), env: { X: 'a b' } });
    expect((await sh.run(`printf '[%s]' [a/$X]`)).stdout).toBe('[[a/a b]]');
    expect((await sh.run(`X='a [b'; printf '[%s]' $X/c]`)).stdout).toBe('[a [b/c]]');
  });

  it('keeps ordinary arguments and quoted wildcards without splitting', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/t/a b1': 'KEEP' });
    const sh = new Shell({ cwd: '/t', fileSystem: fs });
    expect((await sh.run(`X='a b'; printf '[%s]' $X $X"*"`)).stdout).toBe('[a b][a b*]');
  });
});

describe('other token consumers: find -name, grep patterns, and language-service unchanged', () => {
  for (const [line, code, text] of [
    ['echo "$UNSET"/* /\\* l*/', 0, '/1 /a /ab /rd /rld /rlf /t /* ld/\n'],
    [
      `X='a b'; echo $X*`,
      1,
      'sh: Not implemented: shell.word-splitting ("a b*": quote the variable)\n',
    ],
    [
      `X='a b'; rm f | echo $X*`,
      1,
      'sh: Not implemented: shell.word-splitting ("a b*": quote the variable)\n',
    ],
  ] as const) {
    it(`child_process sh -c: ${line}`, async () => {
      const fs = seedTree();
      const at = { cwd: '/t', env: {}, programs: [] };
      const child = createShellChildCommands({ fileSystem: () => fs });
      const command = child.lookup('sh', ['-c', line], at);
      if (command.kind !== 'program') throw new Error(command.kind);
      const output = { stdout: '', stderr: '' };
      const stream = (name: keyof typeof output) => ({
        write: (chunk: Uint8Array | string) => {
          output[name] += typeof chunk === 'string' ? chunk : dec.decode(chunk);
        },
      });
      const exit = await command.run({
        ...at,
        stdout: stream('stdout'),
        stderr: stream('stderr'),
        spawn: async (name) => {
          throw new Error(`unexpected child ${name}`);
        },
      });
      expect(exit).toEqual({ code, signal: null });
      expect(dumpTree(fs)).toBe(TREE);
      expect(output).toEqual({ stdout: code === 0 ? text : '', stderr: code === 0 ? '' : text });
    });
  }

  const hostCommands = [
    'find . -name \\*.ts',
    "find . -name '*.ts'",
    'find . -name "*.ts"',
    "grep 'a*' f",
    'grep a\\* f',
    "grep 'f*' f",
  ];

  for (const command of hostCommands) {
    it(`live GNU parity: ${command}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'glob-consumers-'));
      try {
        mkdirSync(join(dir, 'sub'), { recursive: true });
        writeFileSync(join(dir, 'a.ts'), 'ts\n');
        writeFileSync(join(dir, 'sub', 'b.ts'), 'ts\n');
        writeFileSync(join(dir, 'f'), 'aaa\nbbb\nfoo\n');
        const gnu = spawnSync('bash', ['-c', command], {
          cwd: dir,
          env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
          encoding: 'utf8',
        });

        const fs = new MemoryFsSync();
        fs.mkdirSync('/t/sub', { recursive: true });
        fs.writeFileSync('/t/a.ts', enc.encode('ts\n'));
        fs.writeFileSync('/t/sub/b.ts', enc.encode('ts\n'));
        fs.writeFileSync('/t/f', enc.encode('aaa\nbbb\nfoo\n'));
        const got = await new Shell({ cwd: '/t', fileSystem: fs }).run(command);

        expect(got.exitCode).toBe(gnu.status);
        expect(got.stderr).toBe(gnu.stderr);
        const normLines = (s: string) => s.split('\n').filter(Boolean).sort();
        expect(normLines(got.stdout)).toEqual(normLines(gnu.stdout));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('language-service completion, highlight, and validation keep exact behavior', () => {
    const complete = createShellCompleter({
      mode: () => 'dev',
      commandNames: () => ['echo', 'ls', 'rm'],
      cwd: () => '/t',
      readdirSync: () => [
        { name: 'alpha.ts', isDirectory: false },
        { name: 'dir', isDirectory: true },
      ],
    });
    expect(complete('ec', 2)?.items).toEqual([{ value: 'echo ', display: 'echo' }]);
    expect(complete('X=1 ec', 6)?.items).toEqual([{ value: 'echo ', display: 'echo' }]);
    expect(complete('echo al', 7)?.items).toEqual([{ value: 'alpha.ts ', display: 'alpha.ts' }]);
    expect(shellLineHighlightSpans('echo "a*" \\*')).toEqual([
      { start: 0, end: 4, foreground: '#7fb2ff' },
      { start: 5, end: 9, foreground: '#c4f042' },
    ]);
    expect(validateShellInput('echo a\\*')).toBe('complete');
    expect(validateShellInput('echo a\\')).toBe('incomplete');
    expect(validateShellInput('echo "unterminated')).toBe('incomplete');
  });
});
