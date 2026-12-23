import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { noCoiIoRootImporters } from './no-coi-start-streams.mjs';

const PRIMITIVES = "from '@riftydev/io/internal/primitives';";
/** `file` with its io import put back on the root. */
const onRoot = async (file: string) => {
  const text = await readFile(file, 'utf8');
  expect(text, `${file} imports io's internal/primitives`).toContain(PRIMITIVES);
  return { [file]: text.replace(PRIMITIVES, "from '@riftydev/io';") };
};

it('Workbench worker graphs: no stream stack, builtin names or absences at no-COI start, io in one file per stage', async () => {
  expect(await noCoiIoRootImporters()).toEqual({ startGraph: [], splitsIo: [] });
}, 60_000);

it("reds on PR #1009's line: runtime-worker-boot.ts importing the io root", async () => {
  const boot = 'packages/runtime-js/src/runtime-worker-boot.ts';
  expect(await noCoiIoRootImporters({ sources: await onRoot(boot) })).toEqual({
    startGraph: [boot],
    splitsIo: [boot],
  });
}, 60_000);

it('reds on a root import past the start graph, where nothing beside it takes a stream', async () => {
  const installer = 'packages/npm-client/src/installer.ts';
  expect(await noCoiIoRootImporters({ sources: await onRoot(installer) })).toEqual({
    startGraph: [],
    splitsIo: [installer],
  });
}, 60_000);

// The cut S2 took out, put back: `primitives.ts` re-exporting the names table, or an absence group.
const primitivesWith = async (line: string) => {
  const file = 'packages/io/src/primitives.ts';
  return { [file]: `${await readFile(file, 'utf8')}${line}\n` };
};

it("reds on primitives.ts re-exporting Node's builtin export names", async () => {
  expect(
    await noCoiIoRootImporters({
      sources: await primitivesWith(
        "export { nodeBuiltinExports } from './generated/node-builtin-exports.ts';",
      ),
    }),
  ).toEqual({ startGraph: ['packages/io/src/primitives.ts'], splitsIo: [] });
}, 60_000);

it('reds on primitives.ts re-exporting an absence group', async () => {
  expect(
    await noCoiIoRootImporters({
      sources: await primitivesWith("export { zlibAbsent } from './absent-builtins.ts';"),
    }),
  ).toEqual({ startGraph: ['packages/io/src/primitives.ts'], splitsIo: [] });
}, 60_000);

// A root import past the start graph for the names or an absence alone splits io as any other.
it('reds on a root import past the start graph that takes only an absence', async () => {
  const installer = 'packages/npm-client/src/installer.ts';
  const text = await readFile(installer, 'utf8');
  expect(
    await noCoiIoRootImporters({
      sources: {
        [installer]: `${text}\nimport { zlibAbsent } from '@riftydev/io';\nexport const absent = zlibAbsent;\n`,
      },
    }),
  ).toEqual({ startGraph: [], splitsIo: [installer] });
}, 60_000);
