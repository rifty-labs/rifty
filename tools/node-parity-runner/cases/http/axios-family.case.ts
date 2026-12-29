import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';

// axios 1.13.2 as published, `family` its own option and its agent's, against a server of the project.
export default {
  kind: 'http',
  drainCapMs: 20_000,
  setup: {
    files: npmTreeFiles(new URL('../../fixtures/npm/agent-clients/', import.meta.url), 'tree'),
  },
  code: `
    const http = require('node:http');
    const axios = require('axios');
    (async () => {
      const server = http.createServer((req, res) => req.pipe(res));
      await new Promise((ok) => server.listen(0, ok));
      const { port } = server.address();
      const step = (name, url, options) =>
        axios({ url, method: 'post', data: 'sent', responseType: 'text', ...options }).then(
          ({ status, data }) => console.log(name, status, data),
          ({ name: kind, code, message }) => console.log(name, kind, code, message.replace(/:\\d+$/, ':PORT')),
        );
      for (const family of [4, 6]) {
        await step(family, 'http://localhost:' + port, { family });
        await step(family + ' by address', 'http://127.0.0.1:' + port, { family });
        const httpAgent = new http.Agent({ family, keepAlive: true });
        await step(family + ' of its agent', 'http://localhost:' + port, { httpAgent });
        httpAgent.destroy();
      }
      server.closeAllConnections();
      await new Promise((ok) => server.close(ok));
      const gone = http.createServer();
      await new Promise((ok) => gone.listen(0, ok));
      const free = gone.address().port;
      await new Promise((ok) => gone.close(ok));
      for (const family of [4, 6]) await step(family + ', nobody', 'http://localhost:' + free, { family });
    })();
  `,
} satisfies ParityCase;
