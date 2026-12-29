import type { ParityCase } from '../../src/types.ts';

/**
 * A `dns` request of a child on rifty's same-realm route is the child's: its loop waits for the answer,
 * a chain of them to its last, and none comes once it has ended.
 */
const CALLS = {
  lookup: "dns.lookup('localhost', done)",
  resolve4: "dns.resolve4('localhost', done)",
  'Resolver.resolve4': "new dns.Resolver().resolve4('localhost', done)",
  reverse: "dns.reverse('1.2.3.4', done)",
  lookupService: "dns.lookupService('127.0.0.1', 80, done)",
  'promises.lookup': "dns.promises.lookup('localhost').then(done, done)",
  'promises.resolve4': "dns.promises.resolve4('localhost').then(done, done)",
  'promises.Resolver.resolve4':
    "new dns.promises.Resolver().resolve4('localhost').then(done, done)",
  'promises.reverse': "dns.promises.reverse('1.2.3.4').then(done, done)",
  'promises.lookupService': "dns.promises.lookupService('127.0.0.1', 80).then(done, done)",
};
const chain = (call: string) => `
const dns = require('node:dns');
let left = 3;
const next = () => {
  const done = () => { console.log('answer', left); if (--left > 0) next(); };
  ${call};
};
process.on('exit', () => console.log('exit'));
next();
`;
const ended = (call: string) => `
const dns = require('node:dns');
const done = () => require('node:fs').writeFileSync('heard', '');
${call};
process.exit(0);
`;
const files = Object.fromEntries(
  Object.entries(CALLS).flatMap(([name, call]) => [
    [`project/chain-${name}.cjs`, chain(call)],
    [`project/ended-${name}.cjs`, ended(call)],
  ]),
);

const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: { files },
  code: `
    const { spawn } = require('node:child_process');
    const fs = require('node:fs');
    (async () => {
      for (const name of ${JSON.stringify(Object.keys(CALLS))})
        for (const kind of ['chain', 'ended'])
          await new Promise((resolve) => {
            const child = spawn('node', [kind + '-' + name + '.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
            let out = '';
            child.stdout.on('data', (text) => { out += text; });
            child.on('close', (code) => setTimeout(() => {
              const heard = fs.existsSync('heard');
              fs.rmSync('heard', { force: true });
              console.log(kind, name, code, out.trim().replaceAll('\\n', ', '), heard);
              resolve();
            }, 20));
          });
    })();
  `,
};

export default c;
