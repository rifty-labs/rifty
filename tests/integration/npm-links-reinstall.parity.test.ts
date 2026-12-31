/**
 * `file:libs/a` needs another version of `leaf` than the root: npm 11.21.3 has it in
 * `libs/a/node_modules`. Its command is gone, or never could be there: npm's second install puts the
 * package there anew (`binsExist`) and runs its scripts again. Every file, command and npm's record
 * after it, with and without COI.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, type Outcome, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';
import { recordMatchesDisk, stateOf } from './fixtures/npm-tree-state.ts';

let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({
    absent: { '1.0.0': { bin: { leaf: 'missing.js' } }, '1.1.0': {} },
    valid: { '1.0.0': { bin: { leaf: 'index.js' } }, '1.1.0': {} },
    built: {
      '1.0.0': { bin: { leaf: 'missing.js' }, scripts: { postinstall: 'echo built >> index.js' } },
      '1.1.0': {},
    },
  });
});
afterAll(() => beside?.close());

const project = (leaf: string) => ({
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { [leaf]: '1.1.0', a: 'file:libs/a' },
  }),
  'libs/a/package.json': JSON.stringify({
    name: 'a',
    version: '1.0.0',
    dependencies: { [leaf]: '1.0.0' },
  }),
});

it.each([
  ['its command points at a file the package lacks', 'absent', ''],
  ['its command was removed', 'valid', 'rm libs/a/node_modules/.bin/leaf'],
  ['what its command runs was removed', 'valid', 'rm libs/a/node_modules/valid/index.js'],
  ['nothing changed', 'valid', ''],
  ['a file in it was edited', 'valid', 'echo edited >> libs/a/node_modules/valid/index.js'],
  ['it has a postinstall script and a command to a file it lacks', 'built', ''],
  // What the user did in it goes, and the script builds the file again.
  [
    'its command points at a file it lacks, a file was edited and one added',
    'built',
    'echo edited >> libs/a/node_modules/built/index.js; echo mine > libs/a/node_modules/built/mine.js',
  ],
  [
    'its command was removed, a file was edited and one added',
    'valid',
    'echo edited >> libs/a/node_modules/valid/index.js; echo mine > libs/a/node_modules/valid/mine.js; rm libs/a/node_modules/.bin/leaf',
  ],
])('a package below the directory, %s: the second install', async (_name, leaf, between) => {
  const npm = await beside.npmProject();
  await npm.write(project(leaf));
  const first = await npm.run('npm install');
  expect(first.code, first.output).toBe(0);
  if (between) await npm.run(between);
  const theirs = await npm.run('npm install');
  for (const tier of ['coi', 'no-coi'] as const) {
    const rifty = await beside.riftyProject(tier);
    await rifty.write(project(leaf));
    await rifty.run('npm install');
    if (between) await rifty.run(between);
    const ours: Outcome = await rifty.run('npm install');
    expect(stateOf(ours), `${tier}: ${ours.output}`).toEqual(stateOf(theirs));
    expect(recordMatchesDisk(ours), tier).toEqual([]);
  }
});
