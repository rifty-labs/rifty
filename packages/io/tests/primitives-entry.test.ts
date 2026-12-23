import { expect, it } from 'vitest';
import * as root from '../src/index.ts';
import * as primitives from '../src/primitives.ts';

/** The root's stream stack (`streams/host.ts`): all it has beyond `./internal/primitives`. */
const STREAMS = [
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
  'compose',
  'createHostStreams',
  'finished',
  'getDefaultHighWaterMark',
  'isDisturbed',
  'isErrored',
  'isReadable',
  'isWritable',
  'pipeTask',
  'pipeline',
  'pipelinePromise',
  'rootStreamTick',
  'setDefaultHighWaterMark',
];

// The no-COI owner's start graph imports `./internal/primitives`, what runs a program the root: one
// module instance each (an `EventEmitter` of either is the other's), and the root keeps every name.
it('the root is ./internal/primitives, the same bindings, plus its stream stack', () => {
  for (const name of Object.keys(primitives))
    expect(
      Object.is(root[name as keyof typeof root], primitives[name as keyof typeof primitives]),
      name,
    ).toBe(true);
  expect(
    Object.keys(root)
      .filter((name) => !(name in primitives))
      .sort(),
  ).toEqual(STREAMS);
});
