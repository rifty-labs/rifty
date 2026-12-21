import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DENIED, checkInternalHosts, repoPaths, textScanner } from './internal-hosts.mjs';

// A stand-in label: the real denied ones must not appear in plaintext, tests included.
const LABEL = 'corp-internal';
const ROW = { length: LABEL.length, sha256: createHash('sha256').update(LABEL).digest('hex') };
const hit = (where: string, n: number) =>
  `${where}: ${n} × denied internal-host label (sha256 ${ROW.sha256.slice(0, 12)}…)`;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'internal-hosts-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (path: string, bytes: string | Buffer) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), bytes);
};
const check = (paths: string[]) => checkInternalHosts(root, paths, [ROW]);

describe('a denied label in committed bytes', () => {
  it('is found in a lock URL, reverse-DNS name, e-mail and prose, any case', () => {
    put('a.json', `{\n  "resolved": "https://npm.${LABEL}.example/ms/-/ms-2.1.3.tgz"\n}\n`);
    put('b.md', `line one\nsee ru.${LABEL.toUpperCase()}.app and dev@${LABEL}.example\n`);
    put('c.txt', `the ${LABEL} mirror`);
    expect(check(['a.json', 'b.md', 'c.txt']).violations).toEqual([
      hit('a.json:2', 1),
      hit('b.md:2', 2),
      hit('c.txt:1', 1),
    ]);
  });

  it('is found inside .gz and .tgz, decompressed; a .gz that is not gzip is read raw', () => {
    put('r/report.json.gz', gzipSync(`{"terminalTail":"a\\nGET https://${LABEL}.example/x"}`));
    put('f.tgz', gzipSync(Buffer.concat([Buffer.alloc(512), Buffer.from(`host=${LABEL}\n`)])));
    put('odd.gz', `plain ${LABEL}`);
    expect(check(['r/report.json.gz', 'f.tgz', 'odd.gz']).violations).toEqual([
      hit('r/report.json.gz (decompressed):1', 1),
      hit('f.tgz (decompressed):1', 1),
      hit('odd.gz:1', 1),
    ]);
  });

  it('is found glued to a JSON escape letter or an ANSI colour code (recorded terminal output)', () => {
    put('t.json', `{"tail":"GET x\\n${LABEL}.example/a\\t${LABEL}\\r\\n\\\\n${LABEL}"}\n`);
    put('a.json', `{"tail":"\\u001b[31m${LABEL}.example\\u001b[0m"}\n`);
    put('raw.log', `\u001b[1;32m${LABEL}\u001b[0m\n`);
    expect(check(['t.json', 'a.json', 'raw.log']).violations).toEqual([
      hit('t.json:1', 3),
      hit('a.json:1', 1),
      hit('raw.log:1', 1),
    ]);
  });

  it('a placeholder, a longer label and a public registry pass (declared: glued labels unread)', () => {
    put(
      'ok.json',
      `"https://registry.npmjs.org/x" "https://redacted-mirror.test/x" "${LABEL}-x" "x${LABEL}"`,
    );
    expect(check(['ok.json'])).toEqual({ violations: [], scanned: 1 });
  });

  it('reads regular files only; a missing path or a symlink is skipped', () => {
    put('t.md', LABEL);
    symlinkSync(join(root, 't.md'), join(root, 'link.md'));
    expect(check(['gone.md', 'link.md'])).toEqual({ violations: [], scanned: 0 });
  });
});

// The regex scanner this one replaced (2026-12-16: its lookbehind cost ~18 s of a ~28 s check):
// the oracle. Same verdict is the contract: hits, counts, first lines and their order.
function regexScanner(denied: { length: number; sha256: string }[]) {
  const digest = (t: string) => createHash('sha256').update(t).digest('hex');
  const digests = new Set(denied.map((row) => row.sha256));
  const tokens = [...new Set(denied.map((row) => row.length))].flatMap((n) => [
    new RegExp(`(?<![a-z0-9-])([a-z0-9-]{${n}})(?![a-z0-9-])`, 'giu'),
    new RegExp(
      String.raw`(?:\\[nrtbf]|(?:\x1b|\\u001b)\[[0-9;]*[a-z])([a-z0-9-]{${n}})(?![a-z0-9-])`,
      'giu',
    ),
  ]);
  return (text: string) => {
    const hits = new Map<string, [number, number]>();
    for (const token of tokens)
      for (const match of text.matchAll(token)) {
        const lower = (match[1] ?? '').toLowerCase();
        if (!digests.has(digest(lower))) continue;
        const entry = hits.get(digest(lower)) ?? [0, text.slice(0, match.index).split('\n').length];
        entry[0] += 1;
        hits.set(digest(lower), entry);
      }
    return hits;
  };
}

describe('the scanner gives the verdict of the regex scanner it replaced', () => {
  const rows = (...labels: string[]) =>
    labels.map((l) => ({ length: l.length, sha256: createHash('sha256').update(l).digest('hex') }));
  const same = (denied: { length: number; sha256: string }[], text: string) =>
    expect([...textScanner(denied)(text)], JSON.stringify(text)).toEqual([
      ...regexScanner(denied)(text),
    ]);

  it('on each form: file start and end, glued, every escape, mixed case, two per line, the fold-ins', () => {
    const denied = rows(LABEL, 'mirror-key', 'skip');
    for (const text of [
      LABEL,
      `${LABEL}\n`,
      `x\n${LABEL}`,
      `${LABEL}${LABEL}`,
      `x${LABEL}`,
      `${LABEL}-x`,
      `${LABEL}_x ${LABEL}.y`,
      `a ${LABEL} b ${LABEL.toUpperCase()} c Corp-Internal\n${LABEL}`,
      ...['n', 'r', 't', 'b', 'f'].map((e) => `"\\${e}${LABEL}"`),
      `\\x${LABEL}`,
      `\u001b[31m${LABEL}\u001b[0m`,
      `\u001b[1;32;4m${LABEL}`,
      `\\u001b[0m${LABEL}`,
      `\\u001b[0M${LABEL}`,
      `\u001b[?25h${LABEL}`,
      `\u001b[38:5:2m${LABEL}`,
      `\\x1b[31m${LABEL}`,
      `\\e[31m${LABEL}`,
      // U+017F folds to s, U+212A to k under `iu`: label chars to the regex
      '\u017fkip skip \u017fKIP s\u212aip',
      `\u017f${LABEL} ${LABEL}\u212a \u00e9${LABEL}\u00ff`,
      'mirror-key\r\nMIRROR-KEY\r\n\\nmirror-key',
      '\ud83d\ude00skip\ud83d skip\udc00',
      '',
      '----------- --------',
    ])
      same(denied, text);
  });

  it('on generated texts: label chars, separators, escapes, newlines and fold-ins mixed', () => {
    const denied = rows('ab', 'a-b', 'abc', 'zz9');
    const parts = [
      'a',
      'b',
      'A',
      'B',
      'c',
      'z',
      '9',
      '-',
      ' ',
      '.',
      '\n',
      '\\n',
      '\\t',
      '\u001b[0m',
      '\\u001b[1;2m',
      '\u017f',
      '\u212a',
      '\u00e9',
      '_',
      '\\',
      '\ud83d',
    ];
    let seed = 1;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed;
    };
    for (let i = 0; i < 3000; i++) {
      let text = '';
      for (let k = next() % 40; k > 0; k--) text += parts[next() % parts.length];
      same(denied, text);
    }
  });

  it('inside a .tgz, through the file scan', () => {
    put('f.tgz', gzipSync(Buffer.from(`${LABEL}\nx \\n${LABEL} ${LABEL}x\n${LABEL}`)));
    expect(check(['f.tgz']).violations).toEqual([hit('f.tgz (decompressed):1', 3)]);
  });
});

// The whole-tree scan is not a row here: it is the static stage's `check:internal-hosts` (CI
// `lint-and-typecheck`, required by `CI gate` on every event; the same function over the same
// tracked paths). As a row it repeated that 24-44 s sync scan with no working timer.
describe('the repository tree', () => {
  it('the list holds digests only', () => {
    expect(DENIED.length).toBeGreaterThan(0);
    for (const row of DENIED) expect(row.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('the CLI scans tracked files only and never prints the label', () => {
    const cli = join(process.cwd(), 'tools/checks/internal-hosts.mjs');
    const row = spawnSync(process.execPath, [cli, '--row', LABEL.toUpperCase()], {
      encoding: 'utf8',
    });
    expect(row.stdout.trim()).toBe(`{ length: ${ROW.length}, sha256: '${ROW.sha256}' },`);

    execFileSync('git', ['init', '-q'], { cwd: root });
    put('docs/x.md', `npm.${LABEL}.example`);
    expect(repoPaths(root)).toEqual([]);
    execFileSync('git', ['add', '.'], { cwd: root });
    expect(repoPaths(root)).toEqual(['docs/x.md']);
    // The CLI's list is DENIED; the stand-in is not on it.
    const green = spawnSync(process.execPath, [cli], { cwd: root, encoding: 'utf8' });
    expect(green.status).toBe(0);
    expect(green.stdout).toMatch(/1 tracked file\(s\)/u);
  });
});
