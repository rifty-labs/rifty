// Runs probe.cjs in live Node and in rifty (parity-runner), prints the rows that differ. From the repo root, Linux:
//   d=$(mktemp -d); mkdir $d/src $d/ro; printf R > $d/src/f
//   RO_MOUNT=$d/ro bwrap --dev-bind / / --ro-bind $d/src $d/ro pnpm exec tsx <this file>
import { readFileSync } from 'node:fs';
import { runInNode } from '../../../../../tools/node-parity-runner/src/run-in-node.ts';
import { runInRifty } from '../../../../../tools/node-parity-runner/src/run-in-rifty.ts';

const code = readFileSync(new URL('./probe.cjs', import.meta.url), 'utf8');
const node = (await runInNode({ code, cwd: '/app' })).trimEnd().split('\n');
const guest = { code, cwd: '/home/project/app' };
const realm = await runInRifty(guest, { guestMounts: true });
const remote = await runInRifty(guest, { guestMounts: true, remoteStore: true });
const rifty = realm.trimEnd().split('\n');
console.log(`Node ${process.version}; ${node.length} rows, ${rifty.length} of rifty's`);
console.log(`rifty over a remote store: ${remote === realm ? 'the same' : 'DIFFERS'}`);
for (const [i, row] of node.entries())
  if (row !== rifty[i]) console.log(`${row}\n  rifty: ${rifty[i]?.split(' ## ').at(-1)}`);
process.exit(0);
