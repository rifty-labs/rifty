import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { installStampPath } from '../glue/install-stamp.ts';
import { scriptsOfInstall } from './install-claim-guard.ts';

it('a package with a project installed in it is moved and removed after that project’s claim', async () => {
  const fs = new MemoryFsSync();
  fs.loadFixture({
    [installStampPath('/app/node_modules/x/own')]: '{}',
    [installStampPath('/app/node_modules/y')]: '{}',
  });
  const did: string[] = [];
  const scripts = scriptsOfInstall(
    {
      run: async () => ({ code: 0, signal: null, stdout: '', stderr: '' }),
      rename: async (from) => void did.push(`rename ${from}`),
      remove: async (path) => void did.push(`remove ${path}`),
      toGuestPath: (path) => path,
    },
    {
      duringScripts: (_plan, work) => work(),
      revokeClaims: async (roots) => void did.push(`revoke ${roots}`),
    },
    fs,
  );
  await scripts.rename('/app/node_modules/x', '/app/node_modules/.x-1');
  await scripts.remove('/app/node_modules/y');
  expect(did).toEqual([
    'revoke /app/node_modules/x/own',
    'rename /app/node_modules/x',
    'revoke /app/node_modules/y',
    'remove /app/node_modules/y',
  ]);
});
