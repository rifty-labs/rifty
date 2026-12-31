// tsx probe.mts <shared|worker|kill>: a case that ends with a live same-realm Node child, then the cases after it.
// worker: the first case carries patchesSharedRealm. kill: as the first case ends, SIGKILL what it left alive.
import { globalProcessManager } from '../../../../../packages/kernel/src/index.ts';
import { runInRifty } from '../../../../../tools/node-parity-runner/src/run-in-rifty.ts';
import type { ParityCase } from '../../../../../tools/node-parity-runner/src/types.ts';

const mode = process.argv[2] ?? 'shared';
const say = (line: string) => process.stdout.write(`${line}\n`);
process.on('uncaughtException', (error) => say(`  runner's uncaughtException: ${error}`));

const cp = "const cp = require('node:child_process');";
const spawned = "cp.spawn('node', ['/project/child.cjs'])";
const silent = 'setInterval(() => {}, 50);';
const files = (child: string) => ({ files: { 'project/child.cjs': child } });
const firsts: Record<string, [child: string, code: string]> = {
  'spawn, the child ends in the next case (audit G15)': [
    "setTimeout(() => console.log('child line'), 1250);",
    `const c = ${spawned};
     c.stdout.on('data', () => console.log('from old child'));
     c.on('exit', (code, signal) => console.log('from old exit', code, signal));`,
  ],
  'fork, a silent child': [silent, "cp.fork('/project/child.cjs');"],
  'fork, ended 1 ms before the cap': [
    silent,
    "const c = cp.fork('/project/child.cjs'); setTimeout(() => c.kill('SIGKILL'), 999);",
  ],
  'spawn, a silent child with 200,000 unread stdin bytes': [
    silent,
    `${spawned}.stdin.write(Buffer.alloc(200000));`,
  ],
};
const next: ParityCase = { code: "setTimeout(() => console.log('next fully ran'), 700);" };
const later: ParityCase = {
  cwd: '/project',
  setup: files("console.log('child ran');"),
  code: `${cp} const c = ${spawned};
    c.stdout.on('data', (d) => console.log(String(d).trim()));
    c.on('close', (code) => console.log('close', code));`,
};
const run = (parityCase: ParityCase) =>
  runInRifty(parityCase).then(
    (out) => JSON.stringify(out),
    (error: Error) => `red: ${error.message.slice(0, 50)}`,
  );

for (const [name, [child, code]] of Object.entries(firsts)) {
  const before = new Set(globalProcessManager.list());
  const first = await run({
    cwd: '/project',
    setup: files(child),
    code: `${cp} ${code}`,
    ...(mode === 'worker' ? { patchesSharedRealm: true } : {}),
  });
  const left = globalProcessManager.list().filter((handle) => !before.has(handle));
  if (mode === 'kill') for (const handle of left) handle.kill('SIGKILL');
  say(`${name}\n  first ${first}\n  next ${await run(next)}`);
  say(`  3 later spawn cases ${await run(later)} ${await run(later)} ${await run(later)}`);
}
process.exit(0);
