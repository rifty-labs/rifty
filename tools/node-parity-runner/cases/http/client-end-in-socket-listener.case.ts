import type { ParityCase } from '../../src/types.ts';

// A body written at once, the request ended by a `'socket'` listener: it is told of both before the
// answer, on a connection of its own and on an agent's kept one.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const http = require('node:http');
    const server = http.createServer((q, s) => { q.resume().on('end', () => s.end('b')); });
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      for (const agent of [false, new http.Agent({ keepAlive: true })]) {
        const seen = [];
        await new Promise((resolve) => {
          const req = http.request({ host: '127.0.0.1', port, agent, method: 'POST' });
          req.on('finish', () => seen.push('finish'));
          req.on('response', (res) => { seen.push('response'); res.resume(); });
          req.on('close', resolve);
          req.write('x', () => seen.push('written'));
          req.on('socket', () => req.end(() => seen.push('end callback')));
        });
        console.log(agent ? 'kept' : 'own', seen.join(', '));
        if (agent) agent.destroy();
      }
      server.close();
    });
  `,
} satisfies ParityCase;
