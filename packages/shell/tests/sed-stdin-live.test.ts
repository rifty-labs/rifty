/**
 * `sed` reading stdin against GNU sed 4.9 under bash, B26: a line across two reads, a closed fd 0,
 * `timeout` over input that outlasts it.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell, type StdinReader } from '../src/index.ts';

type Reading = readonly [number, string, string];
const FILES: Readonly<Record<string, string>> = {
  f: 'abc\nxyz\n',
  g: 'g1\ng2\n',
  cut: 'no newline',
};
const enc = new TextEncoder();

/** GNU's: Ubuntu 25.10+ keeps it under a prefix next to uutils. */
const gnu = existsSync('/usr/bin/gnused') ? '/usr/bin/gnused' : '/usr/bin/sed';
const live =
  process.platform === 'linux' &&
  spawnSync(gnu, ['--version'], { encoding: 'utf8' }).stdout?.includes('GNU sed');

/**
 * `input` in reads of `size` bytes; `reused`: each read lands in the one buffer of the last,
 * Node's own, whose `slice()` is no copy.
 */
function chunked(input: string, size: number, reused: boolean): StdinReader {
  const bytes = enc.encode(input);
  const buffer = Buffer.alloc(size);
  let at = 0;
  return {
    read: async () => {
      if (at >= bytes.length) return null;
      const part = bytes.subarray(at, at + size);
      at += part.length;
      if (!reused) return part.slice();
      buffer.set(part);
      return buffer.subarray(0, part.length);
    },
  };
}

/** Lines that keep coming, each read at once, until `ms` have passed: input no `timeout` outlasts. */
function endless(ms: number): StdinReader {
  const until = performance.now() + ms;
  return {
    read: async () => (performance.now() < until ? enc.encode('y\n'.repeat(512)) : null),
  };
}

describe.runIf(live)('sed on stdin, as GNU', () => {
  const root = mkdtempSync(join(tmpdir(), 'rifty-gnu-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const fs = new MemoryFsSync();
  fs.mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(FILES)) {
    writeFileSync(`${root}/${name}`, text);
    fs.writeFileSync(`${root}/${name}`, enc.encode(text));
  }

  const theirs = (line: string, input?: string): Reading => {
    const own = `sed() { (exec -a sed ${gnu} "$@"); }`;
    const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8' };
    const ran = spawnSync('/bin/bash', ['-c', `${own}\n${line}`], { cwd: root, env, input });
    return [ran.status!, ran.stdout.toString(), ran.stderr.toString()];
  };
  const ours = async (line: string, stdin?: StdinReader): Promise<Reading> => {
    const shell = new Shell({ cwd: root, env: {}, fileSystem: fs });
    const ran = await shell.run(line, stdin ? { stdin } : {});
    return [ran.exitCode, ran.stdout, ran.stderr];
  };

  // A line, a wide character and `\r\n` split at every place, by a source with fresh or reused reads.
  const INPUTS = ['abc\nxyz\n', 'привет\r\n😀é\r\n€x\r\nlast', '\r\n\r\nabc\r\n'];
  const SCRIPTS = [
    'sed -n 1p',
    "sed -n '/^abc$/q7'",
    "sed -n '$p'",
    "sed 's/\\r$/!/'",
    "sed -n 's/.$/<&>/p'",
    "sed -n '/^привет\\r$/,/€/p'",
    'sed 2q',
  ];
  describe.each(INPUTS)('input %j', (input) => {
    it.each(SCRIPTS)('%s, at every read size', async (script) => {
      const expected = theirs(script, input);
      const got: Record<string, Reading> = {};
      const want: Record<string, Reading> = {};
      for (const reused of [false, true])
        for (let size = 1; size <= enc.encode(input).length; size++) {
          const key = `${reused ? 'reused' : 'fresh'} ${size}`;
          got[key] = await ours(script, chunked(input, size, reused));
          want[key] = expected;
        }
      expect(got).toEqual(want);
    });
  });

  // `<&-` closes a connected stdin.
  it.each([
    "sed -n '1,3p' <&- && echo published",
    'sed -n 1p <&-; echo $?',
    'sed 1q <&-; echo $?',
    "sed 's/a/b/' <&-; echo $?",
    'sed p f - <&-; echo $?',
    'sed p - f <&-; echo $?',
    'sed p cut - <&-; echo $?',
    "sed -n '$p' f - g <&-; echo $?",
    "sed -n '$p' cut - <&-; echo $?",
    "sed -n '$p' f - - <&-; echo $?",
    "sed -s -n '$p' f - <&-; echo $?",
    "sed -n '1p;$p' - f <&-; echo $?",
    'sed 2q f - <&-; echo $?',
    'sed 3q f - <&-; echo $?',
    'sed p missing - <&-; echo $?',
    "sh -c 'sed 1q; echo $?' <&-",
    '{ sed -n 1p <&-; echo $?; } < f',
    "sed -n '$p' f <&-; echo $?",
    'sed -n 1p </dev/null; echo $?',
  ])('%s', async (line) => {
    expect(await ours(line, chunked('zzz\n', 4, false))).toEqual(theirs(line, 'zzz\n'));
  });

  it('a run given no stdin is one with fd 0 closed', async () => {
    expect(await ours("sed -n '1,3p' && echo published; echo $?")).toEqual(
      theirs("sed -n '1,3p' <&- && echo published; echo $?"),
    );
  });

  // Node opens fd 0 of a child on /dev/null for 'ignore', and its own when started with it closed.
  it("child_process with stdio 'ignore': sh -c sed reads an empty stdin", async () => {
    const line = "sed -n '1,3p' && echo published; echo $?";
    mkdirSync(`${root}/bin`);
    symlinkSync(gnu, `${root}/bin/sed`);
    const node = spawnSync('sh', ['-c', line], {
      cwd: root,
      env: { PATH: `${root}/bin:/usr/bin:/bin` },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const at = { cwd: root, env: {}, programs: [] };
    const found = createShellChildCommands({ fileSystem: () => fs }).lookup('sh', ['-c', line], at);
    if (found.kind !== 'program') throw new Error(`sh lookup: ${found.kind}`);
    const out = { stdout: '', stderr: '' };
    const sink = (stream: keyof typeof out) => ({
      write: (chunk: string | Uint8Array) => {
        out[stream] += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
      },
    });
    const exit = await found.run({
      ...at,
      // What child_process gives a program for 'ignore'.
      stdin: { read: async () => null },
      stdout: sink('stdout'),
      stderr: sink('stderr'),
      spawn: () => Promise.reject(new Error('no child expected')),
    });
    expect([exit.code, out.stdout, out.stderr]).toEqual([
      node.status,
      node.stdout.toString(),
      node.stderr.toString(),
    ]);
  });

  // The input outlasts the limit 40 times over: GNU is ended whatever the host's speed.
  it.each(["timeout 0.05 sed -n '$p'; echo $?", "timeout 0.05 sed -n '/^never$/q5'; echo $?"])(
    '%s over input that never ends',
    async (line) => {
      const expected = theirs(`yes | { ${line}; }`);
      expect(expected).toEqual([0, '124\n', '']);
      expect(await ours(line, endless(2000))).toEqual(expected);
    },
  );
});
