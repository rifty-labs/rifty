import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { NO_COI_START_IO, noCoiStartIo } from './no-coi-start-io.mjs';

const PRIMITIVES = "from '@riftydev/io/internal/primitives';";
/** `file` with its io import put back on the root. */
const onRoot = async (file: string) => {
  const text = await readFile(file, 'utf8');
  expect(text, `${file} imports io's internal/primitives`).toContain(PRIMITIVES);
  return { [file]: text.replace(PRIMITIVES, "from '@riftydev/io';") };
};

it("Workbench worker graphs: the no-COI owner's start graph reaches only NO_COI_START_IO of io, io in one file per stage", async () => {
  expect(await noCoiStartIo()).toEqual({ startGraph: [], splitsIo: [] });
}, 60_000);

it("reds on PR #1009's line: runtime-worker-boot.ts importing the io root", async () => {
  const boot = 'packages/runtime-js/src/runtime-worker-boot.ts';
  expect(await noCoiStartIo({ sources: await onRoot(boot) })).toEqual({
    startGraph: [boot],
    splitsIo: [boot],
  });
}, 60_000);

it('reds on a root import past the start graph, where nothing beside it takes a stream', async () => {
  const installer = 'packages/npm-client/src/installer.ts';
  expect(await noCoiStartIo({ sources: await onRoot(installer) })).toEqual({
    startGraph: [],
    splitsIo: [installer],
  });
}, 60_000);

/**
 * Every io module the root re-exports past `NO_COI_START_IO` (cuts S1, S2, S3 took them out of the
 * start set): Node's streams, builtin export names, absences, `EventEmitter`, `Buffer`, primordials, ….
 */
const ROOT_ONLY = [
  ...new Set(
    [
      ...readFileSync('packages/io/src/index.ts', 'utf8').matchAll(
        /^export (?:\{[^}]*\}|\*) from '\.\/([^']+)';$/gmu,
      ),
    ].map(([, module]) => module),
  ),
].filter((module) => !NO_COI_START_IO.includes(`packages/io/src/${module}`));

it('lists what the root alone has', () => {
  expect(ROOT_ONLY).toEqual(
    expect.arrayContaining([
      'event-emitter.ts',
      'buffer.ts',
      'primordials/node-primordials.ts',
      'absent-builtins.ts',
      'generated/node-builtin-exports.ts',
      'streams/host.ts',
    ]),
  );
});

it.each(ROOT_ONLY)(
  'reds on primitives.ts re-exporting %s',
  async (module) => {
    const file = 'packages/io/src/primitives.ts';
    const sources = { [file]: `${await readFile(file, 'utf8')}export * from './${module}';\n` };
    expect(await noCoiStartIo({ sources })).toEqual({ startGraph: [file], splitsIo: [] });
  },
  60_000,
);

// A root import past the start graph for one name alone splits io as any other.
it.each(['zlibAbsent', 'Buffer', 'EventEmitter'])(
  'reds on a root import past the start graph that takes only %s',
  async (name) => {
    const installer = 'packages/npm-client/src/installer.ts';
    const text = await readFile(installer, 'utf8');
    expect(
      await noCoiStartIo({
        sources: {
          [installer]: `${text}\nimport { ${name} } from '@riftydev/io';\nexport const taken = ${name};\n`,
        },
      }),
    ).toEqual({ startGraph: [], splitsIo: [installer] });
  },
  60_000,
);
