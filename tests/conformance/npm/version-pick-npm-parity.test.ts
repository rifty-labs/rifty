import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RegistryClient, install } from '@riftydev/npm-client';
import { MemoryVfs } from '@riftydev/vfs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePackageTarball } from '../../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { extractNpm } from '../../browser-unit/fixtures/npm-express/oracle.ts';

type Pick = (packument: object, range: string) => { version: string };

// npm 11.21.3's own npm-pick-manifest: the npm beside the running Node may differ.
let npmPick: Pick;
const dir = mkdtempSync(join(tmpdir(), 'rifty-npm-pick-'));
beforeAll(() => {
  extractNpm(dir);
  npmPick = createRequire(join(dir, 'package/package.json'))('npm-pick-manifest');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** `!` marks a deprecated version. */
function packument(versions: readonly string[], latest?: string) {
  return {
    name: 'pkg',
    ...(latest === undefined ? {} : { 'dist-tags': { latest } }),
    versions: Object.fromEntries(
      versions.map((entry) => {
        const version = entry.replace('!', '');
        return [
          version,
          {
            name: 'pkg',
            version,
            ...(entry.endsWith('!') ? { deprecated: 'withdrawn' } : {}),
            dist: { tarball: `http://registry.invalid/pkg-${version}.tgz` },
          },
        ];
      }),
    ),
  };
}

async function installed(pack: ReturnType<typeof packument>, range: string): Promise<string> {
  const vfs = new MemoryVfs();
  const registry = new RegistryClient({
    baseUrl: 'http://registry.invalid',
    maxRetries: 0,
    fetch: async (url) => {
      const version = /pkg-(.+)\.tgz$/.exec(url)?.[1];
      return version
        ? new Response((await makePackageTarball('pkg', version)) as BodyInit)
        : new Response(JSON.stringify(pack));
    },
  });
  await vfs.mkdir('/app', { recursive: true });
  await vfs.writeFile(
    '/app/package.json',
    JSON.stringify({ name: 'app', dependencies: { pkg: range } }),
  );
  await install({ vfs, cwd: '/app', registry, dependencies: { pkg: range } });
  const lock = JSON.parse(new TextDecoder().decode(await vfs.readFile('/app/package-lock.json')));
  return lock.packages['node_modules/pkg'].version;
}

describe('the version a range takes, against npm-pick-manifest of npm 11.21.3', () => {
  it.each([
    ['latest inside the range, a higher one beside it', ['1.0.0', '1.1.0', '1.2.0'], '1.1.0', '^1'],
    ['latest outside the range', ['1.0.0', '1.1.0', '2.0.0'], '2.0.0', '^1'],
    ['highest deprecated', ['1.0.0', '1.1.0!', '2.0.0'], '2.0.0', '^1'],
    ['latest deprecated', ['1.0.0', '1.1.0!'], '1.1.0', '^1'],
    ['latest deprecated, a higher one is not', ['1.0.0', '1.1.0!', '1.2.0'], '1.1.0', '^1'],
    ['latest deprecated, any version', ['1.0.0', '1.1.0!'], '1.1.0', '*'],
    ['the `latest` tag itself, deprecated', ['1.0.0', '1.1.0!'], '1.1.0', 'latest'],
    ['all deprecated', ['1.0.0!', '1.1.0!', '2.0.0'], '2.0.0', '^1'],
    ['all deprecated, a higher one beside `latest`', ['1.0.0!', '1.1.0!'], '1.0.0', '*'],
    ['exact deprecated', ['1.0.0', '1.1.0!'], '1.0.0', '1.1.0'],
    ['no `latest`, any version', ['1.0.0', '1.1.0', '2.0.0-rc.1'], undefined, '*'],
    ['`latest` is a prerelease, any version', ['1.0.0', '2.0.0-rc.1'], '2.0.0-rc.1', '*'],
    ['`latest` is a prerelease, a range', ['1.0.0', '2.0.0-rc.1'], '2.0.0-rc.1', '>=1'],
  ])('%s', async (_, versions, latest, range) => {
    const pack = packument(versions, latest);
    expect(await installed(pack, range)).toBe(npmPick(pack, range).version);
  });

  it('prereleases alone do not satisfy `*`: npm ETARGET, rifty refuses too', async () => {
    const pack = packument(['1.0.0-rc.1']);
    expect(() => npmPick(pack, '*')).toThrow(/No matching version/);
    await expect(installed(pack, '*')).rejects.toThrow(/No matching version/);
  });

  it('`latest` naming an unpublished version is no match either', async () => {
    const pack = packument(['1.0.0'], '1.1.0');
    expect(() => npmPick(pack, 'latest')).toThrow(/No matching version/);
    await expect(installed(pack, 'latest')).rejects.toThrow(/No matching version/);
  });
});
