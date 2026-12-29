/**
 * The original npm over packages whose `os` lists the systems they know: rifty is in no list, the
 * image's npm asks as Linux. `systeminformation` (required by dotenvx 1, which shadcn stands on)
 * is plain JavaScript; `native` is a package of one `cpu`.
 */
import { readFileSync } from 'node:fs';
import { registryLockFile } from '../../registry-locks/locks.ts';

const manifest = new URL('../../registry-locks/bu-npm-linux-os/package.json', import.meta.url);

const native = {
  name: 'native',
  version: '1.0.0',
  lockfileVersion: 3,
  requires: true,
  packages: {
    '': { name: 'native', version: '1.0.0', dependencies: { '@esbuild/linux-x64': '0.28.2' } },
    'node_modules/@esbuild/linux-x64': { version: '0.28.2', cpu: ['x64'], os: ['linux'] },
  },
};

/** Nothing but the install asks the registry. */
const npmrc = 'audit=false\nupdate-notifier=false\n';

export const files = (): Record<string, string> => ({
  '.npmrc': npmrc,
  'native/.npmrc': npmrc,
  'package.json': readFileSync(manifest, 'utf8'),
  ...registryLockFile('package-lock.json', 'bu-npm-linux-os'),
  'native/package.json': JSON.stringify(native.packages['']),
  'native/package-lock.json': JSON.stringify(native),
});

/** npm's own words: it says them on Node 24.16.0 for a system in no `cpu` list too. */
export const NATIVE =
  /npm error notsup Unsupported platform for @esbuild\/linux-x64@0\.28\.2: wanted \{"os":"linux","cpu":"x64"\}/;
export const install = () => (process.env.RIFTY_REGISTRY === 'lock' ? 'npm ci' : 'npm install');
export const LOAD = `node -p "typeof require('systeminformation').cpu + ' ' + process.platform"`;
