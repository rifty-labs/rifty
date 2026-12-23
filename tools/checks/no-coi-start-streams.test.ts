import { readFile } from 'node:fs/promises';
import type { Plugin } from 'esbuild';
import { expect, it } from 'vitest';
import { noCoiStartStreamImporters } from './no-coi-start-streams.mjs';

const BOOT = 'packages/runtime-js/src/runtime-worker-boot.ts';
const PRIMITIVES = "from '@riftydev/io/internal/primitives';";

it("the no-COI owner's start graph holds no Node stream stack", async () => {
  expect(await noCoiStartStreamImporters()).toEqual([]);
}, 60_000);

it("reds on PR #1009's line: runtime-worker-boot.ts importing the io root", async () => {
  let replaced = false;
  const line1009: Plugin = {
    name: 'line-1009',
    setup(build) {
      build.onLoad({ filter: /runtime-worker-boot\.ts$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        replaced = source.includes(PRIMITIVES);
        return { contents: source.replace(PRIMITIVES, "from '@riftydev/io';"), loader: 'ts' };
      });
    },
  };
  expect(await noCoiStartStreamImporters({ plugins: [line1009] })).toEqual([BOOT]);
  expect(replaced, `${BOOT} imports io's internal/primitives`).toBe(true);
}, 60_000);
