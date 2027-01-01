import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';

/** Whose a signal by pid is after `exec`, of `env` and of `timeout` (compat process.md), against live Node and `timeout`. */
const SIGNALS = ['TERM', 'HUP', 'INT', 'QUIT', 'USR1', 'USR2', 'PIPE', 'ALRM'] as const;
// It ends with 128 + the signal: uutils' `timeout` ends so whatever its program's status.
const PROGRAM = `for (const signal of ${JSON.stringify(SIGNALS)})
  process.once('SIG' + signal, (name, number) => { console.log('heard ' + name); process.exit(128 + number); });
setTimeout(() => process.exit(9), 5000); console.log('UP');`;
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

it.each([
  ["sh -c 'exec node'", ['sh', '-c', 'exec node k.cjs']],
  ['env node', ['env', 'node', 'k.cjs']],
  ['timeout', ['timeout', '20', 'node', 'k.cjs']],
  ["sh -c 'exec timeout'", ['sh', '-c', 'exec timeout 20 node k.cjs']],
])('a signal by pid: %s', async (launch, argv) => {
  await Promise.all(
    SIGNALS.map(async (name) => {
      const signal = `SIG${name}` as const;
      const [node, rifty] = await Promise.all([
        sent(nodeSpawn, argv, signal),
        sent(riftySpawn, argv, signal),
      ]);
      const heard = `UP\nheard ${signal}\n${128 + constants.signals[signal]} null`;
      // parity: none for these four of `timeout` (declared, compat process.md): it dies alone of
      // them and its program hears nothing; ALRM is the end of its time.
      const live =
        !launch.includes('timeout') || ['TERM', 'HUP', 'INT', 'QUIT'].includes(name)
          ? heard
          : name === 'ALRM'
            ? 'UP\nheard SIGTERM\n124 null'
            : `UP\nnull ${signal}`;
      expect.soft(node, `Node: ${signal}`).toBe(live);
      expect.soft(rifty, signal).toBe(heard);
    }),
  );
});
