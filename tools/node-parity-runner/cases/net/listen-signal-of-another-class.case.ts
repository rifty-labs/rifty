import type { ParityCase } from '../../src/types.ts';

/**
 * `server.listen({ signal })`: any object with `aborted`, as the `AbortSignal` a DOM library (jsdom
 * under jest) puts on the global.
 */
export default {
  kind: 'http',
  code: `
    const { once } = require('node:events');
    const net = require('node:net');
    const http = require('node:http');
    class Signal extends EventTarget {
      aborted = false;
      abort() {
        this.aborted = true;
        this.dispatchEvent(new Event('abort'));
      }
    }
    (async () => {
    for (const [name, { createServer }] of [['net', net], ['http', http]]) {
      const signal = new Signal();
      const server = createServer().listen({ port: 0, signal });
      await once(server, 'listening');
      signal.abort();
      await once(server, 'close');
      console.log(name, 'closed on abort', server.listening);

      const aborted = new Signal();
      aborted.aborted = true;
      const late = createServer().listen({ port: 0, signal: aborted });
      await once(late, 'close');
      console.log(name, 'closed: aborted before', late.listening);

      for (const bad of [null, {}, 'abort', () => {}, { aborted: false }]) {
        const refused = createServer();
        try {
          refused.listen({ port: 0, signal: bad });
          console.log(name, 'taken');
        } catch (error) {
          console.log(name, error.name, error.code, error.message);
        }
        refused.close();
      }
    }
    })();
  `,
} satisfies ParityCase;
