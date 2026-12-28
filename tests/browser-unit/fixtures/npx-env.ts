import { registryLockFile } from '../../registry-locks/locks.ts';
export function npxFiles(pkg = 'cross-env') {
  const dependencies = pkg === 'cross-env' ? { 'cross-env': '10.1.0' } : { concurrently: '10.1.0' };
  return {
    'package.json': JSON.stringify({ name: 'root', version: '1.0.0', dependencies }),
    ...registryLockFile('package-lock.json', `bu-${pkg}`),
    'probe.cjs': `console.log('CHILD', process.env.CI, process.env.npm_lifecycle_script)`,
    'link.cjs': "require('node:fs').symlinkSync('deep/sub','link')",
    'deep/sub/keep': '',
    'deep/node_modules/.bin/deep': "#!/usr/bin/env node\nimport('../../../probe.cjs');\n",
  };
}
export const shim = "#!/usr/bin/env node\nimport('../../probe.cjs');\n";
export const lines = [
  ['npx cross-env CI=1 probe child', "CHILD 1 'cross-env'"],
  ['npx cross-env CI=1 node-which cross-env', '/node_modules/.bin/cross-env'],
  ['npx -c probe', 'CHILD undefined probe'],
  // Through a link npm looks for the project above the physical directory.
  ['node link.cjs && cd link && npx -c deep', 'CHILD undefined deep'],
] as const;
