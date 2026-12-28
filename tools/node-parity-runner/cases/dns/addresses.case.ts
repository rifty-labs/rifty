import type { ParityCase } from '../../src/types.ts';

/** What `node:dns` answers with no one to ask: an address, this machine's own name; and its argument checks. */
const c: ParityCase = {
  stdin: [],
  code: `
    const dns = require('node:dns');
    const { promisify } = require('node:util');
    const E = (e) => e instanceof Error ? [e.name, e.code, e.errno, e.syscall, e.hostname, e.message].join(' ') : e;
    const said = async (label, run) => {
      try { console.log(label, await new Promise((resolve, reject) => { try { const made = run((...args) => resolve(args.map(E))); made?.then?.(resolve, (e) => resolve(['rejected', E(e)])); } catch (e) { reject(e); } })); }
      catch (e) { console.log(label, 'threw', E(e)); }
    };
    process.on('warning', (warning) => console.log(warning.name, warning.code, warning.message));
    (async () => {
      for (const from of [dns, dns.promises]) for (const name of ['lookup', 'lookupService', 'reverse']) console.log(from[name].name, from[name].length);
      for (const from of [dns, dns.promises]) await said('hints read twice', () => { let reads = 0; return from.lookup('127.0.0.1', { get hints() { if (reads++) throw new Error('read'); return 0; } }, () => {}); });
      await said('hints first', () => dns.lookup('127.0.0.1', { hints: 1, get family() { throw new Error('read'); } }, () => {}));
      for (const host of ['1.2.3.4', '2001:db8::1', '::ffff:127.0.0.1', '0.0.0.0', '::'])
        for (const options of [undefined, 4, 6, { family: 6 }, { all: true }, { all: true, family: 4 }]) {
          await said(host + ' ' + JSON.stringify(options), (done) => options === undefined ? dns.lookup(host, done) : dns.lookup(host, options, done));
          await said('promise', () => dns.promises.lookup(host, options));
        }
      for (const options of [4, 6, { family: 4 }, { family: 6 }, { family: 'IPv4' }, { family: 'IPv6' }, { family: 6, all: true }])
        await said('localhost ' + JSON.stringify(options), (done) => dns.lookup('localhost', options, done));

      for (const options of ['IPv4', true, 8, null, { family: 5 }, { family: '4' }, { family: 'IPv6' }, { hints: 1 }, { hints: 'x' }, { hints: 0x38 },
        { all: 'no' }, { all: null }, { verbatim: 0 }, { order: 'bad' }, { order: 'ipv4first', verbatim: true }]) {
        await said('127.0.0.1 ' + JSON.stringify(options), (done) => { dns.lookup('127.0.0.1', options, done); });
        await said('promise', () => dns.promises.lookup('127.0.0.1', options));
      }
      for (const name of ['', undefined, null, 0, 5, {}]) for (const options of [{}, 6, { all: true }]) {
        await said('name ' + name, (done) => { dns.lookup(name, options, done); });
        await said('promise', () => dns.promises.lookup(name, options));
      }
      for (const args of [['127.0.0.1'], ['127.0.0.1', 'IPv4'], ['127.0.0.1', {}], ['127.0.0.1', 4], ['127.0.0.1', {}, 5]])
        await said('no callback ' + JSON.stringify(args), () => { dns.lookup(...args); });
      const changed = { all: true };
      await said('changed after', (done) => { dns.lookup('localhost', changed, (_, found) => done(Array.isArray(found))); changed.all = false; });
      const { Set: OwnSet } = globalThis;
      const { get } = WeakMap.prototype;
      globalThis.Set = WeakMap.prototype.get = function () { throw new Error('the program\\'s'); };
      const empty = dns.promises.lookup('');
      globalThis.Set = OwnSet;
      WeakMap.prototype.get = get;
      console.log(await empty);
      const { Promise: Own } = globalThis;
      globalThis.Promise = function () { throw new Error('the program\\'s'); };
      const found = dns.promises.lookup('127.0.0.1');
      globalThis.Promise = Own;
      console.log(await found);
      const { test } = RegExp.prototype;
      RegExp.prototype.test = () => { throw new Error('the program\\'s'); };
      const replaced = [];
      dns.lookup('0.0.0.0', (...args) => replaced.push(args));
      try { dns.lookupService('::1%!', 80, () => {}); } catch (e) { replaced.push(e.code); }
      RegExp.prototype.test = test;
      await null; await new Promise(setImmediate);
      console.log(replaced, dns.lookup.length);

      // Not \`::1\`: its name is the hosts file's.
      for (const args of [['127.0.0.1', 8125], ['127.0.0.1', '8125'], ['::ffff:127.0.0.1', 8125], ['::1%', 80], ['::1%!', 80], ['127.0.0.1\\0extra', 80], ['01.2.3.4', 80], ['localhost', 80], [5, 80], [undefined, 80], ['127.0.0.1', 70000], ['127.0.0.1', 'q'], ['127.0.0.1', -1]]) {
        await said('lookupService ' + args, (done) => { dns.lookupService(...args, done); });
        await said('promise', () => dns.promises.lookupService(...args));
      }
      await said('no callback', () => dns.lookupService('127.0.0.1', 80));
      await said('a number', () => dns.lookupService('127.0.0.1', 80, 5));
      await said('no port', () => dns.promises.lookupService('127.0.0.1'));
      for (const name of ['localhost', '', '1.2.3', 5, undefined]) {
        await said('reverse ' + name, (done) => { dns.reverse(name, done); });
        await said('promise', () => dns.promises.reverse(name));
      }
      await said('no callback', () => dns.reverse('127.0.0.1'));
      console.log(await promisify(dns.lookupService)('127.0.0.1', 8125), await promisify(dns.lookup)('1.2.3.4'));
      console.log(require('node:dns/promises').lookupService === dns.promises.lookupService);
    })();
  `,
};

export default c;
