/**
 * A bundled package changed on disk, the record of the tree trusted: npm 11.21.3 leaves it as it is, whatever
 * its `package.json` says, until `npm ci` puts the tarball back. rifty's npm beside it, coi and no-coi.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import {
  type Files,
  type NpmBesideRifty,
  type Outcome,
  type Project,
  npmBesideRifty,
} from './fixtures/npm-beside-rifty.ts';

// Hang guard: a row is nine installs.
vi.setConfig({ testTimeout: 60_000 });

const INNER = 'node_modules/holder/node_modules/inner';
/** `inner` as `holder`'s tarball brings it. */
const BUNDLED: Files = {
  'package.json': JSON.stringify({ name: 'inner', version: '1.0.0', mark: 'bundled' }),
  'index.js': "module.exports = 'bundled 1.0.0';\n",
};

async function holderTarball(): Promise<Uint8Array> {
  const files: Files = {
    'package.json': JSON.stringify({
      name: 'holder',
      version: '1.0.0',
      dependencies: { inner: '1.0.0' },
      bundleDependencies: ['inner'],
    }),
    'index.js': "module.exports = require('inner');\n",
    ...Object.fromEntries(
      Object.entries(BUNDLED).map(([file, text]) => [`node_modules/inner/${file}`, text]),
    ),
  };
  const parts = Object.entries(files).flatMap(([path, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length), padToBlock(body)];
  });
  return await gzip(concat(...parts, TAR_TRAILER));
}

let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty(
    {
      inner: { '1.0.0': {}, '2.0.0': {} },
      holder: { '1.0.0': { dependencies: { inner: '1.0.0' }, bundleDependencies: ['inner'] } },
      extra: { '1.0.0': {} },
      more: { '1.0.0': {} },
    },
    { 'holder@1.0.0': await holderTarball() },
  );
});
afterAll(() => beside?.close());

/** The bundled package's files after the change; a file left out is deleted. */
const EDITS: Readonly<Record<string, Files>> = {
  'its package.json names another version': {
    ...BUNDLED,
    'package.json': JSON.stringify({ name: 'inner', version: '2.0.0', mark: 'edited' }),
  },
  'its package.json names another package': {
    ...BUNDLED,
    'package.json': JSON.stringify({ name: 'other', version: '1.0.0', mark: 'edited' }),
  },
  'its package.json is torn': { ...BUNDLED, 'package.json': '{"name":' },
  'its package.json is gone': { 'index.js': BUNDLED['index.js']! },
  // Alike before rifty left a changed manifest alone.
  'it is gone': {},
  'its code is edited': { ...BUNDLED, 'index.js': "module.exports = 'edited';\n" },
  'it has a file more': { ...BUNDLED, 'extra.txt': 'x' },
};

const app = (isOnTop: boolean): Files => ({
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { holder: '1.0.0', extra: '1.0.0', ...(isOnTop && { inner: '2.0.0' }) },
  }),
});
const inner = ({ installed }: Outcome): Files =>
  Object.fromEntries(
    Object.entries(installed)
      .filter(([path]) => path.startsWith(`${INNER}/`))
      .map(([path, text]) => [path.slice(INNER.length + 1), text]),
  );

/** Installed, then `edited`, then `line`; what it leaves, and what one more `npm install` leaves. */
async function after(project: Project, isOnTop: boolean, edited: Files, line: string) {
  await project.write(app(isOnTop));
  expect((await project.run('npm install')).code).toBe(0);
  const gone = Object.keys(BUNDLED).filter((file) => !(file in edited));
  await project.write(
    Object.fromEntries(Object.entries(edited).map(([file, text]) => [`${INNER}/${file}`, text])),
  );
  if (Object.keys(edited).length === 0) await project.run(`rm -r ${INNER}`);
  else for (const file of gone) await project.run(`rm ${INNER}/${file}`);
  const outcome = await project.run(line);
  return {
    code: outcome.code,
    bundled: inner(outcome),
    then: inner(await project.run('npm install')),
  };
}

const LINES = ['npm install', 'npm install more', 'npm uninstall extra', 'npm install holder'];
it.each(
  Object.keys(EDITS).flatMap((edit) =>
    [false, true].flatMap((isOnTop) =>
      [...LINES, 'npm ci'].map((line) => [edit, isOnTop ? 'inner@2 on top' : 'none on top', line]),
    ),
  ),
)('%s, %s: %s', async (edit, top, line) => {
  const isOnTop = top === 'inner@2 on top';
  const npm = await after(await beside.npmProject(), isOnTop, EDITS[edit]!, line);
  const left = line === 'npm ci' ? BUNDLED : EDITS[edit]!;
  expect(npm).toEqual({ code: 0, bundled: left, then: left });
  for (const tier of ['coi', 'no-coi'] as const)
    expect(await after(await beside.riftyProject(tier), isOnTop, EDITS[edit]!, line), tier).toEqual(
      npm,
    );
});

// Without the record rifty writes the package anew (`hand-patch-without-trusted-record`), npm keeps the
// change: either way a whole one, never a mix of the tarball and the change.
it('the record gone: the bundled package is as npm leaves it, or as its tarball has it', async () => {
  const edited = { ...EDITS['its package.json names another version']!, 'extra.txt': 'x' };
  const line = 'rm node_modules/.package-lock.json; npm install';
  const npm = await after(await beside.npmProject(), false, edited, line);
  expect(npm.bundled).toEqual(edited);
  for (const tier of ['coi', 'no-coi'] as const) {
    const { code, bundled } = await after(await beside.riftyProject(tier), false, edited, line);
    expect(code, tier).toBe(0);
    expect([npm.bundled, BUNDLED], tier).toContainEqual(bundled);
  }
});
