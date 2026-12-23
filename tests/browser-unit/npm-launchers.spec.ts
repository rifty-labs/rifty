/**
 * A cloned project in the Workbench terminal: d3 (its d3-array asks for `internmap@1 - 2`) and two
 * packages with the `esparse` command, then both removed. Output: live Node 24.16.0 + npm 11.21.3 over
 * the same files, 2026-12-23. Every install step against real npm:
 * `tests/integration/npm-launchers.parity.test.ts`.
 */
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';

const packageJson = readFileSync(
  new URL('../registry-locks/bu-d3-esprima/package.json', import.meta.url),
  'utf8',
);
const program = `import { bin, rollups, scaleLinear } from 'd3';
console.log(scaleLinear([0, 10], [0, 100])(3), rollups(['a', 'b', 'a'], (v) => v.length, (d) => d));
console.log(bin().thresholds(3)([1, 2, 3, 9]).map((b) => b.length));
`;
const printed = "30 [ [ 'a', 2 ], [ 'b', 1 ] ]\n[ 3, 1 ]\n";

test('d3 installs and runs; a command two packages claim follows npm, and leaves with them', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'npm-launchers',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    const files = {
      'package.json': packageJson,
      'main.js': program,
      ...registryLockFile('package-lock.json', 'bu-d3-esprima'),
    };
    for (const [path, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const run = async (line: string) => {
      const { exit, out } = await execLine(page, line);
      return { exit, out: stripVTControlCharacters(out) };
    };

    expect(await run('npm install')).toMatchObject({ exit: 0 });
    expect(await run('node main.js')).toEqual({ exit: 0, out: printed });
    expect(await run('npx esparse --version')).toEqual({
      exit: 0,
      out: 'ECMAScript Parser (using Esprima version 4.0.1 )\n\n',
    });

    const manifest = JSON.parse(packageJson);
    manifest.dependencies = { d3: manifest.dependencies.d3 };
    await writeOwnerFile(page, '/scratch/package.json', JSON.stringify(manifest));
    expect(await run('npm install')).toMatchObject({ exit: 0 });
    expect((await readOwnerFile(page, '/scratch/node_modules/.bin/esparse')).ok).toBe(false);
    expect((await readOwnerFile(page, '/scratch/node_modules/.bin/csv2json')).ok).toBe(true);
    expect(await run('node main.js')).toEqual({ exit: 0, out: printed });
  } finally {
    await closeOwner(page);
  }
});
