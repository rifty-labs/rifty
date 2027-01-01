import { spawn as nodeSpawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { globalProcessManager } from '../../packages/kernel/src/index.ts';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';

/**
 * A signal to the group of `sh -c <line>` and by its pid, in one realm, against live Node + `sh`
 * (B43). A shell that is the process runs an `exec` itself: the parent sees the program's end. All
 * else is as it was: a `sh` that lives on ends by the signal, and what only may have given its
 * place away is declared with both readings.
 */
const K = `for (const s of ['SIGINT', 'SIGTERM', 'SIGUSR2']) process.on(s, () => { console.log('k ' + s); process.exit(4); });
setTimeout(() => process.exit(9), 5000); console.log('UP');`;
const LAST_STAGE = 'f() { exec node k.cjs; }; echo t | f; echo AFTER';
const K_LAST = `bash -c 'exec node k.cjs'`;
/** Its own `exec`. */
const GIVEN: readonly (readonly [shell: string, line: string])[] = [
  ['sh', 'exec node k.cjs'],
  ['sh', 'X=1 exec node k.cjs 2>err'],
  ['sh', 'f() { exec node k.cjs; }; f; echo AFTER'],
  ['sh', 'if true; then exec node k.cjs; fi'],
  ['sh', `exec sh -c 'exec sh -c "exec node k.cjs"'`],
  ['sh', `trap '' INT; exec node k.cjs`],
  ['bash', 'exec node k.cjs'],
  ['sh', 'given.sh'],
];
/** The `sh` lives on. */
const KEPT: readonly (readonly [shell: string, line: string])[] = [
  ['sh', 'node k.cjs'],
  ['sh', LAST_STAGE],
  // The stage is over, its `exec` with it.
  ['sh', 'f() { exec sh -c true; }; echo t | f; echo UP; sleep 2; echo AFTER'],
  ['sh', '( exec node k.cjs ); echo AFTER'],
  ['sh', `${K_LAST}; echo AFTER`],
  ['sh', `bash -c 'exec sh -c true'; echo UP; sleep 2; echo AFTER`],
  ['sh', 'timeout --foreground 20 node k.cjs; echo AFTER'],
];
const GIVEN_SH = 'exec node k.cjs 2>&1\n';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGUSR2'] as const;

/** A machine whose `timeout` is not GNU's keeps that under this name. */
const GNU_TIMEOUT = '/usr/bin/gnutimeout';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-group-')));
const fs = new MemoryFsSync();
let riftySpawn: typeof nodeSpawn;
beforeAll(async () => {
  writeFileSync(join(root, 'k.cjs'), K);
  writeFileSync(join(root, 'given.sh'), GIVEN_SH);
  mkdirSync(join(root, 'bin'));
  if (existsSync(GNU_TIMEOUT)) symlinkSync(GNU_TIMEOUT, join(root, 'bin/timeout'));
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(join(root, 'k.cjs'), new TextEncoder().encode(K));
  fs.writeFileSync(join(root, 'given.sh'), new TextEncoder().encode(GIVEN_SH));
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
  shell: string,
  line: string,
  signal: (pid: number) => void,
): Promise<{ out: string; end: string }> {
  const child = spawn(shell, line.endsWith('.sh') ? [line] : ['-c', line], {
    cwd: root,
    detached: spawn === nodeSpawn,
    env: { PATH: `${join(root, 'bin')}:${process.env.PATH}` },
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

type Row = { shell: string; line: string; signal: (typeof SIGNALS)[number]; to: 'group' | 'pid' };
const each = (rows: readonly (readonly [string, string])[], to: Row['to']): Row[] =>
  rows.flatMap(([shell, line]) => SIGNALS.map((signal) => ({ shell, line, signal, to })));
/** Not Node's, as before B43 (compat process.md): something may live on between the two. */
const DECLARED: readonly (Row & { node: string; rifty: string })[] = (
  [
    ['sh', 'exec env X=1 node k.cjs', 'SIGTERM', 'group', '4 null', 'null SIGTERM'],
    ['sh', `exec ${K_LAST}`, 'SIGTERM', 'group', '4 null', 'null SIGTERM'],
    ['sh', 'exec timeout 20 node k.cjs', 'SIGTERM', 'group', '4 null', 'null SIGTERM'],
    ['sh', 'exec timeout 20 node k.cjs', 'SIGUSR2', 'pid', 'null SIGUSR2', '4 null'],
    // bash's last program has its process without `exec`.
    ['bash', 'node k.cjs', 'SIGTERM', 'group', '4 null', 'null SIGTERM'],
    // The signal goes to the program of an `exec` that was not this shell's.
    ['sh', `${K_LAST}; echo AFTER`, 'SIGTERM', 'pid', 'null SIGTERM', '0 null'],
  ] as const
).map(([shell, line, signal, to, node, rifty]) => ({ shell, line, signal, to, node, rifty }));
const ROWS: Row[] = [...each([...GIVEN, ...KEPT], 'group'), ...each(GIVEN, 'pid')];
const both = ({ shell, line, signal, to }: Row) => {
  const group = to === 'group';
  return Promise.all([
    ended(nodeSpawn, shell, line, (pid) => process.kill(group ? -pid : pid, signal)),
    ended(riftySpawn, shell, line, (pid) => globalProcessManager.signal(pid, signal, group)),
  ]);
};
it.concurrent.each(ROWS)('$shell -c $line: $signal to its $to', async (row) => {
  const [node, rifty] = await both(row);
  expect(rifty).toEqual(node);
});
it.concurrent.each(DECLARED)('declared: $shell -c $line: $signal to its $to', async (row) => {
  const [node, rifty] = await both(row);
  expect([node.end, rifty.end]).toEqual([row.node, row.rifty]);
});
