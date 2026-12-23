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

it('Workbench worker graphs: no stream stack at no-COI start, io in one file per stage', async () => {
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
