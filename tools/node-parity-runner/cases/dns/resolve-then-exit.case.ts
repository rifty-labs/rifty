import type { ParityCase } from '../../src/types.ts';

/** `process.exit()` right after the call: no answer comes. A child of a host with no Worker for it ends in its parent's realm. */
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/child.cjs': `
const dns = require('node:dns');
const heard = (name) => () => require('node:fs').writeFileSync(name, '');
dns.resolve4('localhost', heard('heard-callback'));
dns.promises.resolve4('localhost').then(heard('heard-promise'));
dns.resolve('no.such.invalid', heard('heard-refusal'));
dns.promises.resolve('no.such.invalid').catch(heard('heard-rejection'));
process.exit(0);
`,
    },
  },
  code: `
    const { readdirSync } = require('node:fs');
    const child = require('node:child_process').spawn('node', ['child.cjs'], { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('close', (code) =>
      setTimeout(() => console.log(code, readdirSync('.').filter((name) => name.startsWith('heard')).join()), 100));
  `,
};

export default c;
