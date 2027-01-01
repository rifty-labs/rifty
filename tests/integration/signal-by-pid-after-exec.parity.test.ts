import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';

/** Whose a signal by pid is after `exec`, of `env` and of `timeout` (compat process.md), against live Node and `timeout`. */
const SIGNALS = ['TERM', 'HUP', 'INT', 'QUIT', 'USR1', 'USR2', 'PIPE', 'ALRM'] as const;
// Not `once`: GNU's `timeout` signals its program and then its group, the program twice.
const PROGRAM = `for (const signal of ${JSON.stringify(SIGNALS)})
  process.on('SIG' + signal, (name) => { console.log('heard ' + name); process.exit(4); });
setTimeout(() => { console.log('unheard'); process.exit(9); }, 5000); console.log('UP');`;
type Spawn = typeof nodeSpawn;

const cwd = mkdtempSync(join(tmpdir(), 'rifty-by-pid-'));
const fs = new MemoryFsSync();
const view = linkView(fs);
let riftySpawn: Spawn;
beforeAll(async () => {
  writeFileSync(join(cwd, 'k.cjs'), PROGRAM);
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(join(cwd, 'k.cjs'), new TextEncoder().encode(PROGRAM));
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  setSyncMirror(view);
  installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
  const { spawn } = await import('../../packages/runtime-js/src/builtins/child_process.ts');
  riftySpawn = spawn as unknown as Spawn;
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

/** What the program said and how the child ended, sent `signal` by its pid when it is up. */
function sent(spawn: Spawn, [file, ...args]: readonly string[], signal: NodeJS.Signals) {
  const child = spawn(file as string, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  let end = '';
  child.stdout?.on('data', (chunk: unknown) => {
    if (out === '') child.kill(signal);
    out += chunk;
  });
  child.on('exit', (code, by) => {
    end = `${code} ${by}`;
  });
  return new Promise<string>((done) => child.on('close', () => done(`${out}${end}`)));
}

const exits4 = (signal: string): string => `UP\nheard ${signal}\n4 null`;
const both = (argv: readonly string[], signal: NodeJS.Signals) =>
  Promise.all([sent(nodeSpawn, argv, signal), sent(riftySpawn, argv, signal)]);

it.each([
  ["sh -c 'exec node'", ['sh', '-c', 'exec node k.cjs']],
  ['env node', ['env', 'node', 'k.cjs']],
])('a signal by pid: %s', async (_launch, argv) => {
  await Promise.all(
    SIGNALS.map(async (name) => {
      const [node, rifty] = await both(argv, `SIG${name}`);
      expect.soft(node, `Node: ${name}`).toBe(exits4(`SIG${name}`));
      expect.soft(rifty, name).toBe(node);
    }),
  );
});

/** What is installed here: the difference is declared against GNU coreutils (read with 9.4), uutils' may answer otherwise. */
const TIMEOUT = spawnSync('timeout', ['--version'], { encoding: 'utf8' }).stdout?.split('\n')[0];

const needsGnu = (skip: (why: string) => void): void => {
  console.info(`timeout here: ${TIMEOUT}`);
  if (!TIMEOUT?.includes('GNU coreutils')) skip(`declared against GNU coreutils, here: ${TIMEOUT}`);
};

it("a signal by pid, against GNU's timeout: the signal of its -s", async ({ skip }) => {
  needsGnu(skip);
  const [node, rifty] = await both(['timeout', '-s', 'USR2', '20', 'node', 'k.cjs'], 'SIGUSR2');
  expect(node).toBe(exits4('SIGUSR2'));
  expect(rifty).toBe(node);
});

it.for([
  ['timeout', ['timeout', '20', 'node', 'k.cjs']],
  ["sh -c 'exec timeout'", ['sh', '-c', 'exec timeout 20 node k.cjs']],
] as const)("a signal by pid, against GNU's timeout: %s", async ([, argv], { skip }) => {
  needsGnu(skip);
  await Promise.all(
    SIGNALS.map(async (name) => {
      const signal = `SIG${name}` as const;
      const [node, rifty] = await both(argv, signal);
      // parity: none for four of them (declared, compat process.md): GNU's dies alone of USR1, USR2
      // and PIPE, its program lives on, unheard; ALRM is the end of its time.
      const dies = ['USR1', 'USR2', 'PIPE'].includes(name);
      const gnu = name === 'ALRM' ? 'UP\nheard SIGTERM\n124 null' : exits4(signal);
      expect.soft(node, `GNU: ${signal}`).toBe(dies ? `UP\nunheard\nnull ${signal}` : gnu);
      expect.soft(rifty, signal).toBe(exits4(signal));
    }),
  );
});
