/**
 * Whose process is warned, by its own `emitWarning` and under its own `noDeprecation`: streams, the
 * process their core was given, by `host.ts` or bare (`raw`, the isolate guest's way); `events` and
 * `async_hooks`, the registered one, or the console where none is registered. Neither looks for the
 * other's.
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, expect, it, vi } from 'vitest';

/** Records who was warned and, where the method was not called on its process, how. */
const processOf = (name: string, noDeprecation: boolean, seen: string[]) => {
  const own = {
    platform: 'linux',
    nextTick: process.nextTick,
    noDeprecation,
    stdout: undefined,
    stderr: undefined,
    emitWarning(this: unknown, warning: string | Error, _type?: string, code?: string) {
      const called = this === own ? '' : this === undefined ? ' bare' : ' on another object';
      seen.push(`${name}${called} ${typeof warning === 'string' ? code : warning.name}`);
    },
  };
  return own;
};
type Opened = { prototype: { open(): void } };
const files = {
  fs,
  filePromises: fs.promises,
  fileURLToPath,
};

let io: typeof import('../src/index.ts');
let node: typeof import('../src/streams/node/index.ts');
let AsyncResource: typeof import('../src/util/async-resource.ts').AsyncResource;
let seen: string[];
beforeEach(async () => {
  vi.resetModules(); // each deprecation is warned of once per io copy
  seen = [];
  const warn = vi // before io captures it
    .spyOn(console, 'warn')
    .mockImplementation(
      (text: string) => void seen.push(`console ${text.split(' ', 2).join(' ')}`),
    );
  io = await import('../src/index.ts');
  node = await import('../src/streams/node/index.ts');
  ({ AsyncResource } = await import('../src/util/async-resource.ts'));
  return () => warn.mockRestore();
});

/** One warning of each kind: the streams', `async_hooks`', `events`'. */
function warnings(streams: { classes: Record<string, unknown> }): string[] {
  const { prototype } = streams.classes.ReadStream as Opened;
  prototype.open();
  void (AsyncResource.bind(() => {}) as unknown as { asyncResource: unknown }).asyncResource;
  const emitter = new io.EventEmitter().setMaxListeners(1);
  emitter.on('x', () => {}).on('x', () => {});
  return seen.splice(0);
}
const CONSOLE = [
  'console DeprecationWarning: The',
  'console MaxListenersExceededWarning: Possible',
];

const ROWS: readonly (readonly [
  what: string,
  registered: string | undefined,
  passed: string | undefined,
  warned: readonly string[],
  silent: Readonly<Record<string, readonly string[]>>,
])[] = [
  [
    'registered',
    'A',
    undefined,
    ['S DEP0135', 'A DEP0172', 'A MaxListenersExceededWarning'],
    {
      A: ['S DEP0135', 'A MaxListenersExceededWarning'],
      S: ['A DEP0172', 'A MaxListenersExceededWarning'],
    },
  ],
  ['given to bindRootStreams', undefined, 'B', ['B DEP0135', ...CONSOLE], { B: CONSOLE }],
  [
    'one registered, another given',
    'A',
    'B',
    ['B DEP0135', 'A DEP0172', 'A MaxListenersExceededWarning'],
    {
      A: ['B DEP0135', 'A MaxListenersExceededWarning'],
      B: ['A DEP0172', 'A MaxListenersExceededWarning'],
    },
  ],
  [
    'the same registered and given',
    'A',
    'A',
    ['A DEP0135', 'A DEP0172', 'A MaxListenersExceededWarning'],
    { A: ['A MaxListenersExceededWarning'] },
  ],
  ['neither', undefined, undefined, ['S DEP0135', ...CONSOLE], { S: CONSOLE }],
];

/** Node's own call has no receiver; `host.ts` calls the method on its process. */
const CORES = { 'host.ts': '', raw: ' bare' } as const;

it.each(
  ROWS.flatMap(([what, registered, passed, warned, silent]) =>
    (['host.ts', 'raw'] as const).flatMap((core) =>
      [['none', warned] as const, ...Object.entries(silent)].map(
        ([owner, expected]) => [core, what, owner, registered, passed, expected] as const,
      ),
    ),
  ),
)(
  '%s core, process %s, noDeprecation of %s',
  (core, _what, noDeprecation, registered, passed, expected) => {
    const hosts = Object.fromEntries(
      ['A', 'B', 'S'].map((name) => [name, processOf(name, name === noDeprecation, seen)]),
    );
    if (registered !== undefined)
      io.registerBuiltin('process', () => hosts[registered] as unknown as Record<string, unknown>);
    // What a raw core reads of its realm; `host.ts` is handed these.
    io.registerBuiltin('fs', () => ({ ...fs }));
    io.registerBuiltin('url', () => ({ fileURLToPath }));
    // Streams of their own (`S`) where the root ones were given no process.
    const given = hosts[passed ?? 'S'] as object;
    let streams: Pick<ReturnType<typeof io.createHostStreams>, 'classes'>;
    if (core === 'raw') {
      const { internalBinding, bind } = node.coreBindings();
      const load = node.createNodeStreamCore(internalBinding, bind, given);
      streams = { classes: load('internal/fs/streams') as Record<string, unknown> };
    } else
      streams =
        passed === undefined
          ? io.createHostStreams(given, () => files)
          : io.bindRootStreams(given, files);
    expect(warnings(streams)).toEqual(
      expected.map((line) => line.replace(/ (?=DEP0135)/, `${CORES[core]} `)),
    );
  },
);

it('a process without emitWarning given to bindRootStreams changes nothing for `events`', () => {
  io.bindRootStreams({ platform: 'linux', nextTick: process.nextTick }, files);
  const emitter = new io.EventEmitter().setMaxListeners(1);
  emitter.on('x', () => {}).on('x', () => {});
  expect(seen).toEqual(CONSOLE.slice(1));
});
