/** `server.listen({ signal })`: an earlier listener's `stopImmediatePropagation()` does not hide the abort. */
import type { ParityCase } from '../../src/types.ts';

const code = `
  const { once } = require('node:events');
  (async () => {
    for (const name of ['net', 'http']) {
      const controller = new AbortController();
      controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
      const server = require('node:' + name).createServer();
      server.listen({ port: 0, signal: controller.signal });
      await once(server, 'listening');
      controller.abort();
      console.log(name, server.listening);
      if (server.listening) server.close();
    }
  })();
`;

export default {
  kind: 'node-cli-eval', // a Worker of rifty's own: a host signal honours Node's option there
  code: '',
  cwd: '/',
  nodeCliEval: { sequential: [{ label: 'aborts', nodeArgv: ['-e', code] }] },
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
