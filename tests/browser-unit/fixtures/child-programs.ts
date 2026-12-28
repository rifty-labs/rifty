import forkOverloads from '../../../tools/node-parity-runner/cases/child_process/fork-overloads.case.ts';
import channelRef from '../../../tools/node-parity-runner/cases/child_process/ipc-channel-ref.case.ts';
import deliveryCjsModes from '../../../tools/node-parity-runner/cases/child_process/ipc-delivery-cjs-modes.case.ts';
import deliveryEsm from '../../../tools/node-parity-runner/cases/child_process/ipc-delivery-esm.case.ts';
import delivery from '../../../tools/node-parity-runner/cases/child_process/ipc-delivery.case.ts';
import disconnect from '../../../tools/node-parity-runner/cases/child_process/ipc-disconnect.case.ts';
import ends from '../../../tools/node-parity-runner/cases/child_process/ipc-ends.case.ts';
import sendForms from '../../../tools/node-parity-runner/cases/child_process/ipc-send-forms.case.ts';
import { execFileRows } from '../../../tools/node-parity-runner/cases/child_process/same-realm-exec-file.case.ts';
import spawnBin from '../../../tools/node-parity-runner/cases/child_process/spawn-ipc-bin.case.ts';
import spawnEval from '../../../tools/node-parity-runner/cases/child_process/spawn-ipc-eval.case.ts';
import spawnStart from '../../../tools/node-parity-runner/cases/child_process/spawn-ipc-start.case.ts';
import spawnIpc from '../../../tools/node-parity-runner/cases/child_process/spawn-ipc.case.ts';
import autoSelectFamily from '../../../tools/node-parity-runner/cases/net/auto-select-family-default.case.ts';
import tlsClasses from '../../../tools/node-parity-runner/cases/net/tls-classes-at-load.case.ts';
import builtinModule from '../../../tools/node-parity-runner/cases/process/get-builtin-module.case.ts';
import type { ParityCase } from '../../../tools/node-parity-runner/src/types.ts';

/** After `unref()` nothing of a running child holds its parent: neither its pipes nor what runs it. */
const unrefLetsGo: ParityCase = {
  code: `
const started = Date.now();
require('node:child_process')
  .spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], { stdio: 'ignore' })
  .unref();
setTimeout(() => {}, 300);
process.on('exit', () => console.log('held by the child:', Date.now() - started > 4000));
`,
};

const CASES: Record<string, ParityCase> = {
  'spawn-ipc.cjs': spawnIpc,
  'spawn-ipc-bin.cjs': spawnBin,
  'spawn-ipc-eval.cjs': spawnEval,
  'spawn-ipc-start.cjs': spawnStart,
  'send-forms.cjs': sendForms,
  'channel-ref.cjs': channelRef,
  'ipc-disconnect.cjs': disconnect,
  'ipc-delivery.cjs': delivery,
  'ipc-delivery-esm.cjs': deliveryEsm,
  'ipc-delivery-cjs-modes.cjs': deliveryCjsModes,
  'ipc-ends.cjs': ends,
  'fork-overloads.cjs': forkOverloads,
  'exec-file.cjs': execFileRows(['callback', 'promise', 'refused']),
  'unref-lets-go.cjs': unrefLetsGo,
  'builtin-module.cjs': builtinModule,
  'auto-select-family.cjs': autoSelectFamily,
  'tls-classes.cjs': tlsClasses,
};

/** Programs a browser host runs as `node <entry>`. */
export const childProgramEntries = Object.keys(CASES);

const files = Object.entries(CASES).flatMap(([entry, { code, setup }]) => [
  [entry, code],
  ...Object.entries(setup?.files ?? {}).map(([path, body]) => [
    path.slice('project/'.length),
    String(body),
  ]),
]);

/** The programs and what they load, in one flat directory. */
export const childProgramFiles: Record<string, string> = Object.fromEntries(files);
// One case's file over another's would run a program its case never wrote.
for (const [path, body] of files) {
  if (childProgramFiles[path as string] !== body) {
    throw new Error(`two child programs share a file name: ${path}`);
  }
}
