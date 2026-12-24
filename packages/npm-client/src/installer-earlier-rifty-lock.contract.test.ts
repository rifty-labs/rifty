import { readFileSync } from 'node:fs';
import { MemoryVfs } from '@riftydev/vfs';
import { expect, it } from 'vitest';
import { install } from './installer.ts';
import { RegistryClient } from './registry.ts';

const saved = (file: string) =>
  readFileSync(
    new URL(`../../../tests/e2e/fixtures/saved-by-0.12.0/vite-7.3.6/${file}`, import.meta.url),
    'utf8',
  );

/** Rifty 0.12.0 left `peerDependenciesMeta` out: npm would install vite's eleven optional peers. */
it('refuses the lock an earlier rifty wrote, by name, before a request or a write', async () => {
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  const lock = saved('package-lock.json');
  await vfs.writeFile(
    '/project/package.json',
    '{"name":"saved","dependencies":{"vite":"7.3.6"}}\n',
  );
  await vfs.writeFile('/project/package-lock.json', lock);
  const requests: string[] = [];
  const registry = new RegistryClient({
    baseUrl: 'https://registry.test',
    maxRetries: 0,
    fetch: async (url) => {
      requests.push(url);
      return new Response('', { status: 503 });
    },
  });

  await expect(install({ vfs, cwd: '/project', registry })).rejects.toMatchObject({
    name: 'NotImplementedError',
    feature: 'npm-client.lockfile.earlier-rifty',
    message: expect.stringContaining('delete it and run npm install'),
  });
  expect(requests).toEqual([]);
  expect(await vfs.readFileText('/project/package-lock.json')).toBe(lock);
  expect(await vfs.exists('/project/node_modules')).toBe(false);
});
