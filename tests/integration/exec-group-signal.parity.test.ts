import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { globalProcessManager } from '../../packages/kernel/src/index.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';

/**
 * A signal to the group of `sh -c <line>`, in one realm, against live Node + `sh` (B43): what `exec`
 * replaced ends as its program; a `sh` that stays ends by the signal, whatever `exec` ran below it.
 */
const K = `for (const s of ['SIGINT', 'SIGTERM', 'SIGUSR2']) process.on(s, () => { console.log('k ' + s); process.exit(4); });
setTimeout(() => process.exit(9), 5000); console.log('UP');`;
const LINES = [
  'exec node k.cjs',
  'exec env X=1 node k.cjs',
  'f() { exec node k.cjs; }; f; echo AFTER',
  `exec bash -c 'exec node k.cjs'`,
  'f() { exec node k.cjs; }; echo t | f; echo AFTER',
  // The stage is over, its `exec` with it.
  'f() { exec sh -c true; }; echo t | f; echo UP; sleep 2; echo AFTER',
  `bash -c 'exec node k.cjs'; echo AFTER`,
  `bash -c 'exec sh -c true'; echo UP; sleep 2; echo AFTER`,
];
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGUSR2'] as const;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-group-')));
const fs = new MemoryFsSync();
let riftySpawn: typeof nodeSpawn;
beforeAll(async () => {
  writeFileSync(join(root, 'k.cjs'), K);
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(join(root, 'k.cjs'), new TextEncoder().encode(K));
  const view = linkView(fs);
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  setSyncMirror(view);
  installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
  const { spawn } = await import('../../packages/runtime-js/src/builtins/child_process.ts');
  riftySpawn = spawn as unknown as typeof nodeSpawn;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function ended(
  spawn: typeof nodeSpawn,
  line: string,
  signal: (pid: number) => void,
): Promise<{ out: string; end: string }> {
  const child = spawn('sh', ['-c', line], {
    cwd: root,
    detached: spawn === nodeSpawn,
    env: { PATH: process.env.PATH },
  });
  child.stdin.end();
  let out = '';
  let sent = false;
  child.stdout.on('data', (chunk) => {
    out += chunk;
    if (sent || !out.includes('UP')) return;
    sent = true;
    signal(child.pid as number);
  });
  return new Promise((done) =>
    child.on('close', (code, by) => done({ out, end: `${code} ${by}` })),
  );
}

it.each(LINES.flatMap((line) => SIGNALS.map((signal) => [line, signal] as const)))(
  '%s: %s',
  async (line, signal) => {
    const node = await ended(nodeSpawn, line, (pid) => process.kill(-pid, signal));
    const rifty = await ended(riftySpawn, line, (pid) =>
      globalProcessManager.signal(pid, signal, true),
    );
    expect(rifty).toEqual(node);
  },
);
