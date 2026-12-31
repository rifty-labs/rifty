/**
 * B26, `unbounded-read`: the line is stopped, or its `timeout` rings, while `sed` reads input that
 * outlasts it. The command ends with the line; it prints nothing it had not printed.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { beforeAll, expect, it } from 'vitest';
import { Shell, type StdinReader } from '../src/index.ts';

const enc = new TextEncoder();
// Parsed in 0.35 s on a loaded host: past the 50 ms sed runs before it looks at the line.
const BIG = Array.from({ length: 1_000_000 }, (_, i) => `entry line number ${i}`).join('\n');
const fs = new MemoryFsSync();
fs.writeFileSync('/big', enc.encode(`${BIG}\n`));
const shell = () => new Shell({ cwd: '/', env: {}, fileSystem: fs });
// Loaded: Stop lands in the loop, not in the commands' first import.
beforeAll(() => shell().run('timeout 9 sed 1q big'));

/** Lines that keep coming, each read at once, until `ms` have passed. */
function endless(ms: number): StdinReader {
  const until = performance.now() + ms;
  return {
    read: async () => (performance.now() < until ? enc.encode('y\n'.repeat(512)) : null),
  };
}

const stopped = async (line: string, stdin?: StdinReader) => {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 5);
  const ran = await shell().run(line, {
    signal: stop.signal,
    awaitAbortSettlement: true,
    ...(stdin && { stdin }),
  });
  return [ran.exitCode, ran.stdout, ran.stderr];
};

it("Stop ends sed -n '$p' over a big file", async () => {
  expect(await stopped("sed -n '$p' big")).toEqual([130, '', '']);
  expect((await shell().run('sed 1q big')).stdout).toBe('entry line number 0\n');
});

it("Stop ends sed -n '$p' over input that never ends", async () => {
  expect(await stopped("sed -n '$p'", endless(2000))).toEqual([130, '', '']);
});

it("timeout ends sed -n '$p' over a big file", async () => {
  const ran = await shell().run("timeout 0.01 sed -n '$p' big; echo $?");
  expect([ran.exitCode, ran.stdout, ran.stderr]).toEqual([0, '124\n', '']);
});
