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
 * A signal to the group of `sh -c <line>` and by its pid, in one realm, against live Node + `sh` (B43):
 * what `exec` replaced ends as its program; a `sh` that stays ends by the signal, whatever `exec` ran below it.
 */
const K = `for (const s of ['SIGINT', 'SIGTERM', 'SIGUSR2']) process.on(s, () => { console.log('k ' + s); process.exit(4); });
setTimeout(() => process.exit(9), 5000); console.log('UP');`;
const LAST_STAGE = 'f() { exec node k.cjs; }; echo t | f; echo AFTER';
const K_LAST = `bash -c 'exec node k.cjs'`;
/** The program has the place: of a `sh` by `exec`; of a bash, its last simple command has it too. */
const GIVEN: readonly (readonly [shell: string, line: string])[] = [
  ['sh', 'exec node k.cjs'],
  ['sh', 'exec env X=1 node k.cjs'],
  ['sh', 'f() { exec node k.cjs; }; f; echo AFTER'],
  ['sh', `exec ${K_LAST}`],
  ['sh', `exec bash -c 'bash -c "exec node k.cjs"'`],
  ['bash', 'node k.cjs'],
  ['bash', `echo b; X=1 ${K_LAST}`],
  // It catches INT and TERM and passes them on; of USR2 it dies alone.
  ['sh', 'exec timeout 20 node k.cjs'],
];
const KEPT: readonly (readonly [shell: string, line: string])[] = [
  ['sh', 'node k.cjs'],
  ['sh', 'true && node k.cjs'],
  ['bash', 'true; true && node k.cjs'],
  ['bash', 'f() { node k.cjs; }; f'],
  ['bash', 'last.sh'],
  ['sh', LAST_STAGE],
  // The stage is over, its `exec` with it.
  ['sh', 'f() { exec sh -c true; }; echo t | f; echo UP; sleep 2; echo AFTER'],
  ['sh', `${K_LAST}; echo AFTER`],
  ['sh', `bash -c 'exec sh -c true'; echo UP; sleep 2; echo AFTER`],
  ['bash', `${K_LAST} 2>err`],
];
/** A file's last program is bash's child. */
const LAST_SH = 'node k.cjs\n';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGUSR2'] as const;

/** A machine whose `timeout` is not GNU's keeps that under this name. */
const GNU_TIMEOUT = '/usr/bin/gnutimeout';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-exec-group-')));
const fs = new MemoryFsSync();
let riftySpawn: typeof nodeSpawn;
beforeAll(async () => {
  writeFileSync(join(root, 'k.cjs'), K);
  writeFileSync(join(root, 'last.sh'), LAST_SH);
  mkdirSync(join(root, 'bin'));
  if (existsSync(GNU_TIMEOUT)) symlinkSync(GNU_TIMEOUT, join(root, 'bin/timeout'));
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(join(root, 'k.cjs'), new TextEncoder().encode(K));
  fs.writeFileSync(join(root, 'last.sh'), new TextEncoder().encode(LAST_SH));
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
const TIMEOUT = 'exec timeout 20 node k.cjs';
/** Not Node's, as before B43 (compat process.md): what Node and rifty end with. */
const DECLARED: readonly (Row & { node: string; rifty: string })[] = [
  // `timeout` does not tell which signals it catches (backlog: shell/timeout-tells-no-signals).
  {
    ...{ shell: 'sh', line: TIMEOUT, signal: 'SIGUSR2', to: 'pid' },
    ...{ node: 'null SIGUSR2', rifty: '4 null' },
  },
  // bash waits for its program after an INT it does not catch, rifty's ends at once, `exec` below it or not
  // (backlog: runtime-js/killed-sh-gaps).
  ...[
    LAST_STAGE,
    'f() { node k.cjs; }; echo t | f; echo AFTER',
    `${K_LAST}; echo AFTER`,
    `bash -c 'node k.cjs'; echo AFTER`,
  ].map((line) => ({
    ...({ shell: 'bash', line, signal: 'SIGINT', to: 'pid' } as const),
    ...{ node: '0 null', rifty: 'null SIGINT' },
  })),
];
const declared = (row: Row): boolean =>
  DECLARED.some(
    ({ line, signal, to }) => line === row.line && signal === row.signal && to === row.to,
  );
const ROWS: Row[] = [
  ...each(GIVEN, 'group'),
  ...each(KEPT, 'group').filter(({ shell, signal }) => shell !== 'bash' || signal !== 'SIGINT'),
  ...each(GIVEN, 'pid').filter((row) => !declared(row)),
  { shell: 'sh', line: `${K_LAST}; echo AFTER`, signal: 'SIGTERM', to: 'pid' },
  { shell: 'sh', line: 'exec timeout -s USR2 20 node k.cjs', signal: 'SIGUSR2', to: 'pid' },
  { shell: 'sh', line: `trap '' INT; exec node k.cjs`, signal: 'SIGUSR2', to: 'pid' },
  { shell: 'bash', line: 'timeout 20 node k.cjs', signal: 'SIGUSR2', to: 'pid' },
  { shell: 'bash', line: 'env X=1 timeout 20 node k.cjs', signal: 'SIGUSR2', to: 'pid' },
];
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
