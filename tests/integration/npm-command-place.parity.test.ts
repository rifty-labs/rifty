/**
 * What the first `npm install` leaves at `node_modules/.bin/<command>`, by what stood there: npm
 * 11.21.3 and rifty, with and without COI, over one local registry. A place where rifty differs is
 * declared with what it leaves, and is red once it is as npm.
 */
import { dirname } from 'node:path';
import { type InstallScriptHost, RegistryClient, install } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

const postinstall = { scripts: { postinstall: 'exit 0' } };
let both: NpmBesideRifty;
beforeAll(async () => {
  both = await npmBesideRifty({
    'there-plain': { '1.0.0': { bin: { a: 'index.js' } } },
    'there-scripts': { '1.0.0': { bin: { a: 'index.js' }, ...postinstall } },
    'absent-plain': { '1.0.0': { bin: { a: 'none.js' } } },
    'absent-scripts': { '1.0.0': { bin: { a: 'none.js' }, ...postinstall } },
  });
});
afterAll(() => both?.close());

const PLACES = ['file', 'empty directory', 'directory', 'own link', 'dangling link', 'nothing'];
/** The owner of the command, its file, whether a script runs. npm runs `prepare` of a directory alone. */
const OWNERS = [
  ['directory', 'there', 'plain'],
  ['directory', 'there', 'scripts'],
  ['directory', 'absent', 'plain'],
  ['directory', 'absent', 'scripts'],
  ['directory', 'prepared', 'scripts'],
  ['registry', 'there', 'plain'],
  ['registry', 'there', 'scripts'],
  ['registry', 'absent', 'plain'],
  ['registry', 'absent', 'scripts'],
] as const;

/** What rifty leaves instead: docs/backlog/npm-client/program-install-small-gaps.md, "What stands at a
 * command of a package of the registry". */
const DECLARED: Readonly<Record<string, string>> = {
  'registry, there, plain: directory': 'ENOTEMPTY, directory of x',
  'registry, absent, plain: file': '0, nothing',
  'registry, absent, plain: empty directory': '0, nothing',
  'registry, absent, plain: directory': 'ENOTEMPTY, directory of x',
  'registry, absent, plain: own link': '0, nothing',
  'registry, absent, plain: dangling link': '0, nothing',
  'registry, absent, scripts: file': '0, nothing',
  'registry, absent, scripts: empty directory': '0, nothing',
  'registry, absent, scripts: directory': '0, nothing',
  'registry, absent, scripts: own link': '0, nothing',
  'registry, absent, scripts: dangling link': '0, nothing',
};

const cells = OWNERS.flatMap(([kind, target, scripts]) =>
  PLACES.map((place) => ({
    ...{ kind, target, scripts, place },
    cell: `${kind}, ${target}, ${scripts}: ${place}`,
  })),
);

it('declares only what the table has', () => {
  expect(cells).toHaveLength(54);
  const names = cells.map(({ cell }) => cell);
  expect(Object.keys(DECLARED).filter((cell) => !names.includes(cell))).toEqual([]);
});

const TARGETS = { there: 'cli.js', absent: 'none.js', prepared: 'built.js' };
const PLACE = 'node_modules/.bin/a';
const LOOK = `if [ -L ${PLACE} ]; then echo "link to $(readlink ${PLACE})"; elif [ -d ${PLACE} ]; then echo "directory of $(ls ${PLACE})"; elif [ -e ${PLACE} ]; then echo "file: $(cat ${PLACE})"; else echo nothing; fi > seen`;

it.concurrent.each(cells)('$cell', { timeout: 60_000 }, async (row) => {
  const { kind, target, scripts, place, cell } = row;
  const name = kind === 'directory' ? 'a' : `${target}-${scripts}`;
  const prepare = target === 'prepared' ? 'cp cli.js built.js' : 'exit 0';
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      ...{ name: 'app', version: '1.0.0' },
      dependencies: { [name]: kind === 'directory' ? 'file:libs/a' : '1.0.0' },
    }),
    'node_modules/.bin/other': '',
    ...(kind === 'directory' && {
      'libs/a/package.json': JSON.stringify({
        ...{ name, version: '1.0.0', bin: { a: TARGETS[target] } },
        ...(scripts === 'scripts' && { scripts: { prepare } }),
      }),
      'libs/a/cli.js': '#!/usr/bin/env node\n',
    }),
    ...(place === 'file' && { [PLACE]: 'mine' }),
    ...(place === 'directory' && { [`${PLACE}/x`]: 'mine' }),
  };
  const link = { 'own link': `../${name}/package.json`, 'dangling link': '../nowhere' }[place];

  const npm = await both.npmProject();
  await npm.write(files);
  const before = link
    ? `ln -s ${link} ${PLACE}`
    : place === 'empty directory'
      ? `mkdir ${PLACE}`
      : ':';
  const { code } = await npm.run(`${before} && npm install`);
  const theirs = `${code}, ${(await npm.run(LOOK)).own.seen?.trim()}`;

  const declared = DECLARED[cell];
  if (declared !== undefined) expect(theirs, 'as npm now: no gap to declare').not.toBe(declared);
  for (const runtimeTier of ['coi', 'no-coi'] as const) {
    const memory = createMemoryFs();
    const fileSystem = new LinkResolvingFsSync(memory.fsSync);
    const vfs = new LinkResolvingVfs(memory.vfs, fileSystem);
    for (const [path, text] of Object.entries(files)) {
      await vfs.mkdir(dirname(`/w/${path}`), { recursive: true });
      await vfs.writeFile(`/w/${path}`, text);
    }
    if (link) await vfs.symlink(link, `/w/${PLACE}`);
    else if (place === 'empty directory') await vfs.mkdir(`/w/${PLACE}`);
    const host: InstallScriptHost = {
      async run({ command, path, env }) {
        const shell = new Shell({ cwd: path, env: { ...env }, fileSystem, shName: 'sh' });
        const { exitCode, stdout, stderr } = await shell.run(command);
        return { code: exitCode, signal: null, stdout, stderr };
      },
      rename: async (from, to) => fileSystem.renameSync(from, to),
      remove: (path) => vfs.rm(path, { recursive: true, force: true }),
    };
    const ended = await install({
      ...{ vfs, cwd: '/w', runtimeTier, scripts: host, onSubstitution: () => {} },
      registry: new RegistryClient({ baseUrl: both.origin, maxRetries: 0 }),
    }).then(
      () => 0,
      (error: Error & { code?: string }) => error.code ?? error.message,
    );
    const entry = (await vfs.readdir('/w/node_modules/.bin')).find((found) => found.name === 'a');
    const names = async () => (await vfs.readdir(`/w/${PLACE}`)).map((found) => found.name);
    const left = !entry
      ? 'nothing'
      : entry.isSymbolicLink
        ? `link to ${await vfs.readlink(`/w/${PLACE}`)}`
        : entry.isDirectory
          ? `directory of ${(await names()).join(' ')}`.trim()
          : `file: ${await vfs.readFileText(`/w/${PLACE}`)}`;
    expect(`${ended}, ${left}`, runtimeTier).toBe(declared ?? theirs);
  }
});
