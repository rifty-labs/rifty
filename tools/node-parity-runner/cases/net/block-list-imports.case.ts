import type { ParityCase } from '../../src/types.ts';

/**
 * The first read of `net.BlockList` (its file, ADR-0640) through an import, after the program replaced
 * built-ins; then a class put in its place, which imports see at `syncBuiltinESMExports()`.
 */
const c: ParityCase = {
  kind: 'http',
  patchesSharedRealm: true,
  setup: {
    files: {
      'names.mjs': `
import net, { BlockList, SocketAddress as Address } from 'node:net';
import * as all from 'net';
export const names = () => [BlockList, all.BlockList, net.BlockList];
export const parse = (text) => Address.parse(text).port;
`,
    },
  },
  code: `
    const net = require('node:net');
    const { syncBuiltinESMExports } = require('node:module');
    (async () => {
      const esm = await import('./names.mjs');
      const cjs = await import('node:net');
      syncBuiltinESMExports();
      const { defineProperty } = Object;
      const NodeSymbol = Symbol;
      const iterator = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator);
      const fail = (name) => () => { throw Error(name); };
      let first;
      Object.defineProperty(Array.prototype, Symbol.iterator, { ...iterator, value: fail('iterator') });
      Object.defineProperty = fail('defineProperty');
      globalThis.Symbol = fail('Symbol');
      try { first = esm.names()[0].name; } catch (e) { first = e.message; }
      globalThis.Symbol = NodeSymbol;
      Object.defineProperty = defineProperty;
      Object.defineProperty(Array.prototype, Symbol.iterator, iterator);
      const { URL } = globalThis;
      globalThis.URL = fail('URL');
      const port = esm.parse('1.2.3.4:81');
      globalThis.URL = URL;
      const real = net.BlockList;
      const own = Object.getOwnPropertyDescriptor(net, 'BlockList');
      const mock = class Mock {};
      const seen = (when) => console.log(when, ...[...esm.names(), cjs.BlockList].map((one) => one === real ? 'real' : one === mock ? 'mock' : one));
      console.log(first, port, cjs.default === net, 'BlockList' in cjs, new cjs.BlockList().check('::1', 'ipv6'));
      seen('at first');
      Object.defineProperty(net, 'BlockList', { value: mock, configurable: true, enumerable: true });
      seen('replaced');
      syncBuiltinESMExports();
      seen('synced');
      delete net.BlockList;
      syncBuiltinESMExports();
      seen('deleted');
      Object.defineProperty(net, 'BlockList', own);
      seen('put back');
      syncBuiltinESMExports();
      seen('synced again');
    })();
  `,
};

export default c;
