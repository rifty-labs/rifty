/** No lock: npm 11.21.3 starts from `node_modules/.package-lock.json`, unless a directory is newer. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Files, type NpmBesideRifty, npmBesideRifty } from './fixtures/npm-beside-rifty.ts';

let beside: NpmBesideRifty;
beforeAll(async () => {
  beside = await npmBesideRifty({ ahead: { '1.0.0': {}, '2.0.0': {} }, gone: { '1.0.0': {} } });
});
afterAll(() => beside?.close());

const project = (ahead: string): Files => ({
  'package.json': JSON.stringify({
    name: 'app',
    version: '1.0.0',
    dependencies: { ahead, gone: '1.0.0' },
  }),
});
const HOUR = 3_600_000;
const TREE = 'node_modules/ahead/package.json';

it.each([
  ['the installed version stays', 'install', false, '1.0.0'],
  ['the installed version stays', 'uninstall gone', false, '1.0.0'],
  ['the package is newer than the record: the record is not trusted', 'install', true, '2.0.0'],
])('%s: npm %s', async (_name, command, isNewer, version) => {
  const npm = await beside.npmProject();
  await npm.write(project('1.0.0'));
  const { own: _own, installed, record } = await npm.run('npm install');
  const tree = { ...installed, 'node_modules/.package-lock.json': JSON.stringify(record) };
  let lock: unknown;
  for (const tier of [undefined, 'coi', 'no-coi'] as const)
    for (const whose of tier ? ['npm’s tree', 'its own'] : ['its own']) {
      const session = tier ? await beside.riftyProject(tier) : npm;
      if (whose === 'its own') {
        await session.write(project('1.0.0'));
        await session.run('npm install');
      } else await session.write(tree);
      await session.write(project('latest'));
      await session.date('node_modules', new Date(Date.now() - HOUR));
      if (isNewer) await session.date('node_modules/ahead', new Date());
      const after = await session.run(`rm -f package-lock.json; npm ${command}`);
      const about = `${tier ?? 'npm'}: ${whose}`;
      expect(after.code, about).toBe(0);
      expect(JSON.parse(after.installed[TREE]!).version, about).toBe(version);
      const { packages } = JSON.parse(after.own['package-lock.json']!);
      // npm leaves out where it does not know it; rifty asks (`installed-packages-are-fetched-again`).
      if (isNewer) packages['node_modules/gone'] = packages['node_modules/gone'].version;
      lock ??= packages;
      expect(packages, about).toEqual(lock);
    }
});
