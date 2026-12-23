import { expect, it } from 'vitest';
import * as root from '../src/index.ts';
import * as primitives from '../src/primitives.ts';

/**
 * What only runs a program, all the root has beyond `./internal/primitives`: its stream stack
 * (`streams/host.ts`), Node's builtin export names and the absence groups.
 */
const PROGRAM_ONLY = [
  'Duplex',
  'PassThrough',
  'Readable',
  'Stream',
  'Transform',
  'Writable',
  'addAbortSignal',
  'bindChildPipeCallback',
  'bindRootStreams',
  'browserWebStreams',
  'childProcessAbsent',
  'compose',
  'createHostStreams',
  'fetchAbsent',
  'finished',
  'getDefaultHighWaterMark',
  'isDisturbed',
  'isErrored',
  'isReadable',
  'isWritable',
  'netAbsent',
  'nodeBuiltinExports',
  'pipeTask',
  'pipeline',
  'pipelinePromise',
  'readlineAbsent',
  'rootStreamTick',
  'setDefaultHighWaterMark',
  'sqliteAbsent',
  'vmAbsent',
  'wasiAbsent',
  'workerThreadsAbsent',
  'zlibAbsent',
];

// The no-COI owner's start graph imports `./internal/primitives`, what runs a program the root: one
// module instance each (an `EventEmitter` of either is the other's), and the root keeps every name.
it('the root is ./internal/primitives, the same bindings, plus what only runs a program', () => {
  for (const name of Object.keys(primitives))
    expect(
      Object.is(root[name as keyof typeof root], primitives[name as keyof typeof primitives]),
      name,
    ).toBe(true);
  expect(
    Object.keys(root)
      .filter((name) => !(name in primitives))
      .sort(),
  ).toEqual(PROGRAM_ONLY);
});
