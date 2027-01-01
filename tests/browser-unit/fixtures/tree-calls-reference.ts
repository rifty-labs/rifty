/**
 * Prints `tree-calls.reference.txt`: each tree call under Node with GNU coreutils, as the Workbench
 * project's shape (`node_modules` with a package). Node's tree has no install record: there the tree
 * directory's identity stands for it (replaced or removed = gone). A plain file is at its place, so
 * that the calls at it or copying it meet one, except where the calls empty the tree. Run where `node` is v24.16.0 and `cp` GNU coreutils 9.4 (CI's
 * ubuntu-24.04): `node --experimental-strip-types tests/browser-unit/fixtures/tree-calls-reference.ts`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROGRAM, outcomeOf, treeCalls } from './tree-calls.ts';

const node = execFileSync('node', ['--version'], { encoding: 'utf8' }).trim();
const cp = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0] ?? '';
if (node !== 'v24.16.0' || cp !== 'cp (GNU coreutils) 9.4')
  throw new Error(`Node v24.16.0 and GNU cp 9.4 only; here ${node}, ${cp}`);
const root = mkdtempSync(join(tmpdir(), 'tree-calls-'));
try {
  const P = join(root, 'app');
  mkdirSync(P);
  writeFileSync(join(P, 'package.json'), '{"name":"app"}');
  writeFileSync(join(P, 'tree-calls.cjs'), PROGRAM);
  const lines = [`# Node ${node}, ${cp}`];
  for (const call of treeCalls()) {
    const record = call.target === 'record';
    // A plain file at the record's place, for the calls that copy it; none where the tree is emptied.
    const plain = record || !call.name.startsWith('emptied:');
    const install = `rm -rf node_modules tree-calls-scratch && mkdir -p node_modules/leaf node_modules/tree-calls-inside && echo 1 > node_modules/leaf/index.js && echo a > node_modules/tree-calls-inside/a.txt${plain ? ` && echo '{"version":4}' > node_modules/.rifty-install-stamp.json` : ''}`;
    const out = execFileSync('bash', ['-c', `${install}; ${call.line(P)}`], {
      cwd: P,
      encoding: 'utf8',
      env: { ...process.env, ...(record ? {} : { TREE_CALLS_NODE_TREE: '1' }) },
    });
    const [result, state] = outcomeOf(out);
    lines.push(
      `${call.name}: ${result} | record ${state === 'same' ? 'same' : state.endsWith('-> absent') || !record ? 'no durability -> absent' : state}`,
    );
  }
  console.log(lines.join('\n'));
} finally {
  rmSync(root, { recursive: true, force: true });
}
