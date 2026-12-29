import type { ParityCase } from '../../src/types.ts';

/** What a program has done to its `dns` is nothing to its child on rifty's same-realm route. */
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: {
    files: {
      'project/plain.cjs': "console.log('no dns used');",
      'project/dns.cjs': `
        const dns = require('node:dns');
        const own = dns.promises;
        console.log(own === require('node:dns/promises'), typeof own.lookup);
        for (const name of ['getDefaultResultOrder', 'setDefaultResultOrder'])
          console.log(name, dns[name] === own[name]);
        console.log(String(dns.lookup).includes('[native code]'));
        dns.lookup('127.0.0.1', 4, (error, address) => console.log(error, address));
      `,
    },
  },
  code: `
    const { spawn } = require('node:child_process');
    const dns = require('node:dns');
    const run = (file) => new Promise((resolve) => {
      const child = spawn('node', [file], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (text) => { out += text; });
      child.stderr.on('data', (text) => { out += text; });
      child.on('close', (code) => { console.log(file, code, out.trim()); resolve(); });
    });
    const alter = {
      nothing() {},
      mock() { dns.lookup = (host, family, done) => done(null, 'the mock of the parent'); },
      getter() { Object.defineProperty(dns, 'lookup', { configurable: true, enumerable: true, get() { throw new Error('read'); } }); },
      promises() { delete dns.promises; },
    };
    (async () => {
      const { lookup, promises } = dns;
      for (const [name, change] of Object.entries(alter)) {
        console.log(name);
        change();
        await run('plain.cjs');
        await run('dns.cjs');
        Object.defineProperty(dns, 'lookup', { value: lookup, writable: true, configurable: true, enumerable: true });
        dns.promises ?? Object.defineProperty(dns, 'promises', { value: promises, writable: true, configurable: true, enumerable: true });
      }
    })();
  `,
};

export default c;
