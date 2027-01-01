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

const HOLDER = { dependencies: { inner: '1.0.0' }, bundleDependencies: ['inner'] };
/** Its tarball has `inner` too, and nothing says so: no package of the tree, only files. */
const STOW = { dependencies: { inner: '^1.0.0' } };

/** `name@1.0.0` with `inner` in it. */
const around = (name: string, fields: object): Files => ({
  'package.json': JSON.stringify({ name, version: '1.0.0', ...fields }),
  'index.js': "module.exports = require('inner');\n",
  ...Object.fromEntries(
    Object.entries(BUNDLED).map(([file, text]) => [`node_modules/inner/${file}`, text]),
  ),
});
async function tarball(files: Files): Promise<Uint8Array> {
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
      inner: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} },
      holder: { '1.0.0': HOLDER },
      stow: { '1.0.0': STOW },
      extra: { '1.0.0': {} },
      more: { '1.0.0': {} },
    },
    {
      'holder@1.0.0': await tarball(around('holder', HOLDER)),
      'stow@1.0.0': await tarball(around('stow', STOW)),
      'inner@1.1.0': await tarball({
        'package.json': JSON.stringify({ name: 'inner', version: '1.1.0' }),
        'only-1.1.0.js': '',
      }),
    },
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
  'it has a package more': { ...BUNDLED, 'node_modules/mine/package.json': '{"name":"mine"}' },
};

const app = (isOnTop: boolean, more: object = {}): Files => ({
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { holder: '1.0.0', extra: '1.0.0', ...(isOnTop && { inner: '2.0.0' }), ...more },
  }),
});
const inner = ({ installed }: Outcome): Files =>
  Object.fromEntries(
    Object.entries(installed)
      .filter(([path]) => path.startsWith(`${INNER}/`))
      .map(([path, text]) => [path.slice(INNER.length + 1), text]),
  );

/** Installed, then `edited`, then `line`; what it leaves, and what one more `npm install` leaves. */
async function after(project: Project, files: Files, edited: Files, line: string) {
  await project.write(files);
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
  const npm = await after(await beside.npmProject(), app(isOnTop), EDITS[edit]!, line);
  const left = line === 'npm ci' ? BUNDLED : EDITS[edit]!;
  expect(npm).toEqual({ code: 0, bundled: left, then: left });
  for (const tier of ['coi', 'no-coi'] as const)
    expect(
      await after(await beside.riftyProject(tier), app(isOnTop), EDITS[edit]!, line),
      tier,
    ).toEqual(npm);
});

/** What is at `dir` and below it, after `line` and after one more `npm install`. */
async function left(project: Project, dir: string, line: string) {
  const at = ({ code, installed }: Outcome) => ({
    code,
    files: Object.entries(installed).filter(([path]) => `${path}/`.startsWith(`${dir}/`)),
  });
  return [at(await project.run(line)), at(await project.run('npm install'))];
}

it.each(['a link', 'a file'])('%s in the place of the bundled package stays', async (what) => {
  const run = async (project: Project) => {
    await project.write({ ...app(false), 'mine/package.json': BUNDLED['package.json']! });
    expect((await project.run('npm install')).code).toBe(0);
    await project.run(`rm -r ${INNER}`);
    if (what === 'a link') await project.link('../../../mine', INNER);
    else await project.write({ [INNER]: 'mine' });
    return await left(project, INNER, 'npm install more');
  };
  const npm = await run(await beside.npmProject());
  const stays = { code: 0, files: [[INNER, what === 'a link' ? '-> ../../../mine' : 'mine']] };
  expect(npm).toEqual([stays, stays]);
  for (const tier of ['coi', 'no-coi'] as const)
    expect(await run(await beside.riftyProject(tier)), tier).toEqual(npm);
});

// Not bundled: a package of its own stands where the tarball around it has a copy.
it('a package placed over a copy in the tarball around it is replaced whole', async () => {
  const PLACED = 'node_modules/stow/node_modules/inner';
  const wants = (version: string): Files => ({
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: { stow: '1.0.0', inner: '2.0.0' },
      overrides: { stow: { inner: version } },
    }),
  });
  const run = async (project: Project) => {
    await project.write(wants('1.1.0'));
    const first = await project.run('npm install');
    expect(Object.keys(first.installed)).toContain(`${PLACED}/only-1.1.0.js`);
    await project.write(wants('1.0.0'));
    return await left(project, PLACED, 'npm install');
  };
  const npm = await run(await beside.npmProject());
  expect(npm[0]!.files.map(([path]) => path)).toEqual([
    `${PLACED}/index.js`,
    `${PLACED}/package.json`,
  ]);
  for (const tier of ['coi', 'no-coi'] as const)
    expect(await run(await beside.riftyProject(tier)), tier).toEqual(npm);
});

it('a copy in the tarball that nothing says is bundled leaves with the next install', async () => {
  const run = async (project: Project) => {
    await project.write({
      'package.json': JSON.stringify({
        name: 'app',
        version: '1.0.0',
        dependencies: { stow: '1.0.0', inner: '1.0.0' },
      }),
    });
    return await left(project, 'node_modules/stow/node_modules', 'npm install');
  };
  const npm = await run(await beside.npmProject());
  expect(npm.map(({ files }) => files.length)).toEqual([2, 0]);
  for (const tier of ['coi', 'no-coi'] as const)
    expect(await run(await beside.riftyProject(tier)), tier).toEqual(npm);
});

// Without the record rifty writes the package anew (`hand-patch-without-trusted-record`), npm keeps the
// change: either way a whole one, never a mix of the tarball and the change. What is below `lib` is not written.
it('the record gone: the bundled package is as npm leaves it, or as its tarball has it', async () => {
  const edited = { ...EDITS['its package.json names another version']!, 'extra.txt': 'x' };
  const line = 'rm node_modules/.package-lock.json; npm install';
  const files = {
    ...app(true, { lib: 'file:lib' }),
    'lib/package.json': JSON.stringify({
      name: 'lib',
      version: '1.0.0',
      dependencies: { inner: '1.1.0' },
    }),
  };
  const npm = await after(await beside.npmProject(), files, edited, line);
  expect(npm.bundled).toEqual(edited);
  for (const tier of ['coi', 'no-coi'] as const) {
    const { code, bundled } = await after(await beside.riftyProject(tier), files, edited, line);
    expect(code, tier).toBe(0);
    expect([npm.bundled, BUNDLED], tier).toContainEqual(bundled);
  }
});
