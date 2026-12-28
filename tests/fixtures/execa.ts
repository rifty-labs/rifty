import { readFileSync } from 'node:fs';
import { registryLockFile } from '../registry-locks/locks.ts';

export const files = {
  'package.json': readFileSync(
    new URL('../registry-locks/bu-execa/package.json', import.meta.url),
    'utf8',
  ),
  ...registryLockFile('package-lock.json', 'bu-execa'),
  'run.mjs': `
    import { execa, $ } from 'execa';
    console.log(JSON.stringify([
      (await execa('echo')).stdout,
      (await execa('node', ['-e', 'console.log(1+1)'])).stdout,
      (await execa('node', ['-e', 'process.exit(7)'], { reject: false })).exitCode,
      (await $\`echo tag\`).stdout,
    ]));
  `,
};
