/**
 * Every shell command that reads stdin, against GNU on CI's userland (B42): a host reader that
 * reuses its buffer, gives a slice of a shared one or a view of a longer one, at every read size;
 * and stdin from a pipe, a here-doc, `<`. Answers recorded (`fixtures/stdin-readers/`, `capture.sh`):
 * GNU in ubuntu 24.04, git on the recording host; a machine with the recording's programs answers
 * them again; `RIFTY_CAPTURE=gnu` (`git`) records that set anew.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { Shell, type StdinReader } from '../src/index.ts';

/** Status, stdout (latin1; a long one by length and digest), stderr. */
type Answer = readonly [number, string, string];
interface Recording {
  readonly programs: Record<'gnu' | 'git', string>;
  readonly rows: Record<string, Answer>;
}
const fixture = new URL('../fixtures/stdin-readers/linux.json', import.meta.url);
const recording = JSON.parse(readFileSync(fixture, 'utf8')) as Recording;
const version = (line: string) =>
  spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8' }).stdout?.trim() ?? '';
const programs = {
  gnu: version(
    'bash -c \'echo "bash $BASH_VERSION"\'; for p in cat wc head tail sort uniq sed grep xargs timeout; do $p --version | head -n 1; done',
  ),
  git: version('git --version'),
};
const capture = process.env.RIFTY_CAPTURE as keyof typeof programs | undefined;
afterAll(() => {
  if (!capture) return;
  const now = { ...recording, programs: { ...recording.programs, [capture]: programs[capture] } };
  writeFileSync(fixture, `${JSON.stringify(now, null, 2)}\n`);
});

/** The recorded answer; where this machine has the recording's programs, theirs now too. */
function recorded(set: keyof typeof programs, key: string, now: () => Answer): Answer {
  if (capture === set || programs[set] === recording.programs[set]) {
    const answer = now();
    if (capture === set) (recording.rows as Record<string, Answer>)[key] = answer;
    expect.soft(answer, `the recorded answer: ${key}`).toEqual(recording.rows[key]);
  }
  const row = recording.rows[key];
  if (!row) throw new Error(`no recorded answer: ${key}`);
  return row;
}

const enc = new TextEncoder();
const shown = (bytes: Uint8Array): string =>
  bytes.length <= 300
    ? Buffer.from(bytes).toString('latin1')
    : `${bytes.length} bytes, sha256 ${createHash('sha256').update(bytes).digest('hex')}`;

const LONG = Array.from(
  { length: 4000 },
  (_, i) => `строка ${String(i).padStart(5, '0')} ${i % 7 ? 'x' : 'y'}\n`,
).join('');
const INPUTS: Readonly<Record<string, string>> = {
  empty: '',
  'no final newline': 'abc\nxyz',
  crlf: 'abc\r\nxyz\r\n\r\n',
  'wide characters': 'привет\n😀é x\n€\n',
  nul: 'a\0b\nx\0\nz\n',
  'over 64 KiB': LONG,
};
/**
 * Each reader of stdin: through the shared drain, then those with a loop of their own. `cat -v`, not
 * `-A`: `backlog/shell/cat-show-ends-last-line`; `wc` of one count: `backlog/shell/wc-stdin-column-width`.
 */
const LINES = [
  'wc -l',
  'wc -w',
  'wc -c',
  'wc -m',
  'head -n 1',
  'head -n -1',
  'head -c 5',
  'tail -n 1',
  'tail -n +2',
  'tail -c 3',
  'grep -n ""',
  'grep -c x',
  'cat -n',
  'cat -v',
  'cat',
  'cat | wc -l',
  "sed -n 'p'",
  'sort',
  'uniq -c',
  "xargs printf '[%s]\\n'",
  'while IFS= read -r l; do printf \'[%s]\\n\' "$l"; done',
  'x=$(</dev/stdin); printf \'[%s]\' "$x"',
  'timeout 10 wc -l',
];
/**
 * Rows rifty answers otherwise from any source, not of B42: bash warns of the NUL a `$(<f)` drops
 * (`backlog/shell/bash-line-differences`).
 */
const ELSEWHERE: Readonly<Record<string, readonly string[]>> = {
  nul: ['x=$(</dev/stdin); printf \'[%s]\' "$x"'],
};

/** How the input reaches `{ line; }`; a here-doc holds no NUL and ends in a newline. */
const KINDS = {
  reader: (line: string) => line,
  pipe: (line: string) => `cat f | { ${line}; }`,
  'here-doc': (line: string, input: string) =>
    input.includes('\0')
      ? null
      : `{ ${line}; } <<'EOF'\n${input}${input === '' || input.endsWith('\n') ? '' : '\n'}EOF`,
  file: (line: string) => `{ ${line}; } < f`,
} as const;

/**
 * A host's reader of `input`, `size` bytes a read at most, honoring `length`. `fresh`: new bytes
 * each read; the others hand out memory they fill again: `reused` one buffer (Node's), `offset`
 * slots of a shared store past its start, `longer` the start of a longer store of junk.
 */
const SOURCES = ['fresh', 'reused', 'offset', 'longer'] as const;
function source(input: string, size: number, kind: (typeof SOURCES)[number]): StdinReader {
  const bytes = enc.encode(input);
  const cap = Math.max(1, Math.min(size, bytes.length));
  const reused = Buffer.alloc(cap);
  const shared = new ArrayBuffer(16 + 3 * cap);
  const longer = new Uint8Array(cap + 64).fill(0xff);
  let at = 0;
  let reads = 0;
  return {
    read: async (_signal, length) => {
      if (at >= bytes.length) return null;
      const part = bytes.subarray(at, at + Math.min(size, length ?? size));
      at += part.length;
      if (kind === 'fresh') return part.slice();
      const into =
        kind === 'reused'
          ? reused.subarray(0, part.length)
          : kind === 'offset'
            ? new Uint8Array(shared, 16 + (reads++ % 3) * cap, part.length)
            : longer.subarray(0, part.length);
      into.set(part);
      return into;
    },
  };
}
const SIZES = [1, 2, 3, 7, 4096, Number.POSITIVE_INFINITY];

/** bash's answer to `line`, its stdin a pipe of `input` (Node's `input` is a socket: no `/dev/stdin`). */
function theirs(line: string, input: string, env: Record<string, string> = {}): Answer {
  const root = mkdtempSync(join(tmpdir(), 'rifty-stdin-'));
  try {
    writeFileSync(join(root, 'f'), input);
    const ran = spawnSync('/bin/sh', ['-c', 'cat f | exec /bin/bash -c "$1"', 'sh', line], {
      cwd: root,
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8', ...env },
    });
    return [ran.status!, shown(ran.stdout), ran.stderr.toString()];
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function ours(
  line: string,
  input: string,
  stdin?: StdinReader,
  env: Record<string, string> = {},
): Promise<Answer> {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/w', { recursive: true });
  fs.writeFileSync('/w/f', enc.encode(input));
  const out: Buffer[] = [];
  const ran = await new Shell({ cwd: '/w', env, fileSystem: fs }).run(line, {
    ...(stdin && { stdin }),
    onOutput: (bytes, stream) => void (stream === 'stdout' && out.push(Buffer.from(bytes))),
  });
  return [ran.exitCode, shown(Buffer.concat(out)), ran.stderr];
}

describe.each(Object.entries(INPUTS))('input: %s', (name, input) => {
  const lines = LINES.filter((line) => !ELSEWHERE[name]?.includes(line));
  it.each(lines)('%s, as GNU at every read size, from every reader', async (line) => {
    const got: Record<string, Answer> = {};
    const want: Record<string, Answer> = {};
    for (const [kind, shape] of Object.entries(KINDS)) {
      const shaped = shape(line, input);
      if (shaped === null) continue;
      const expected = recorded('gnu', JSON.stringify([kind, name, line]), () =>
        theirs(shaped, input),
      );
      if (kind !== 'reader') {
        got[kind] = await ours(shaped, input);
        want[kind] = expected;
        continue;
      }
      for (const from of SOURCES)
        for (const size of SIZES) {
          got[`${from} ${size}`] = await ours(shaped, input, source(input, size, from));
          want[`${from} ${size}`] = expected;
        }
    }
    expect(got).toEqual(want);
  });
});

/** `git commit -F -` and `git apply` read stdin through the same drain. */
const IDENTITY = {
  GIT_AUTHOR_NAME: 'A',
  GIT_AUTHOR_EMAIL: 'a@example.com',
  GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'A',
  GIT_COMMITTER_EMAIL: 'a@example.com',
  GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};
const patch = (text: string) => {
  const lines = text.split('\n').slice(0, -1);
  return `diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}\n`).join('')}`;
};
const GIT: ReadonlyArray<readonly [string, string, string]> = [
  ...['no final newline', 'crlf', 'wide characters', 'over 64 KiB'].map(
    (name) =>
      [
        'git init -q && git commit -q --allow-empty -F - && git log -1 --format=%B',
        name,
        INPUTS[name]!,
      ] as const,
  ),
  ...['wide characters', 'over 64 KiB'].map(
    (name) =>
      ['git init -q && git apply && cat n', `patch of ${name}`, patch(INPUTS[name]!)] as const,
  ),
];
describe.each(GIT)('%s, input: %s', (line, name, input) => {
  it('as git at every read size, from every reader', async () => {
    const env = { ...IDENTITY, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    const expected = recorded('git', JSON.stringify(['reader', name, line]), () =>
      theirs(line, input, env),
    );
    const got: Record<string, Answer> = {};
    const want: Record<string, Answer> = {};
    for (const from of SOURCES)
      for (const size of SIZES) {
        got[`${from} ${size}`] = await ours(line, input, source(input, size, from), IDENTITY);
        want[`${from} ${size}`] = expected;
      }
    expect(got).toEqual(want);
  });
});
