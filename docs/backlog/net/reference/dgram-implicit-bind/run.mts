// pnpm exec tsx docs/backlog/net/reference/dgram-implicit-bind/run.mts node|rifty
import { readFileSync } from 'node:fs';
import { runInNode } from '../../../../../tools/node-parity-runner/src/run-in-node.ts';
import { runInRifty } from '../../../../../tools/node-parity-runner/src/run-in-rifty.ts';

const code = readFileSync(new URL('program.cjs', import.meta.url), 'utf8');
const run = process.argv[2] === 'node' ? runInNode : runInRifty;
process.stdout.write(await run({ code, drainCapMs: 10_000 }));
process.exit();
