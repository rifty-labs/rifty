// Probe: what of live Node the no-COI verdict reads, per pin kind of the spec's programs. Usage (repo root):
//   pnpm exec tsx docs/backlog/toolchain-build/reference/node-file-oracles-at-once/counts.mts
import {
  builtinPrograms,
  entryPrograms,
  fatalPrograms,
  nodeFilePins,
} from '../../../../../tests/browser-unit/fixtures/node-file-programs.ts';
import {
  stackHookFatalPrograms,
  stackHookPrograms,
  stackHookRealmPrograms,
} from '../../../../../tests/browser-unit/fixtures/stack-hook-programs.ts';
import { noCoiNeverEnding } from '../../../../../tests/browser-unit/fixtures/unsettled-tla-programs.ts';
const ps = [
  ...entryPrograms.filter((p) => !noCoiNeverEnding.has(p.name)),
  ...builtinPrograms,
  ...stackHookPrograms,
  ...fatalPrograms,
  ...stackHookFatalPrograms,
  ...stackHookRealmPrograms,
];
const pin = (p: (typeof ps)[number]) => nodeFilePins['no-COI'][p.name];
const c = {
  programs: ps.length,
  node: ps.filter((p) => pin(p) === 'node').length,
  exact: ps.filter((p) => typeof pin(p) === 'object').length,
  other: ps
    .filter((p) => typeof pin(p) === 'string' && pin(p) !== 'node')
    .map((p) => `${p.name}:${pin(p)}`),
  nodeStdout: ps.filter((p) => p.nodeStdout !== undefined).length,
  nodeInvariant: ps.filter((p) => p.nodeInvariant !== undefined).length,
};
console.log(JSON.stringify(c));
