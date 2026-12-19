/**
 * A Node module the composition left out (ADR-0621): default, named (the names Vite 7.3.6 links
 * from `node:http`), namespace and dynamic imports all link and evaluate; nothing here reads a
 * member. Use is no parity: `packages/runtime-js/src/module-loader/absent-builtin.test.ts`.
 */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'esm',
  composedWithoutNet: true,
  code: `
    import http, { STATUS_CODES, createServer, get } from 'node:http';
    import { createServer as createServer$1, get as get$1 } from 'node:https';
    import * as net from 'node:net';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const https = await import('node:https');
    console.log(JSON.stringify([
      typeof http,
      http === require('node:http'),
      https.default === require('https'),
      net.default === require('net'),
      // Sorted: backlog runtime-js/builtin-esm-namespace-key-order.
      Object.keys(https).sort(),
      Object.keys(net).sort(),
    ]));
  `,
};

export default c;
