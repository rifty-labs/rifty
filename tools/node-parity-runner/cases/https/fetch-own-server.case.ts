import type { ParityCase } from '../../src/types.ts';
import { pemKeys } from '../crypto/pem-keys.ts';

const program = `
const https = require('node:https');
const read = (name) => require('node:fs').readFileSync(name + '.pem');
const server = https.createServer({ key: read('agent1-key'), cert: read('agent1-cert') }, async (req, res) => {
  let size = 0;
  for await (const part of req) size += part.length;
  if (req.url === '/204') return res.writeHead(204).end();
  if (req.url === '/moved') return res.writeHead(302, { location: '/a' }).end();
  res.setHeader('x-a', 'b');
  res.end([req.method, req.url, size, req.headers.host.replace(/\\d+$/, 'N'), req.socket.encrypted].join());
});
server.listen(0, async () => {
  const url = 'https://localhost:' + server.address().port;
  const say = (path, init) => fetch(path.startsWith('/') ? url + path : path, init).then(
    async (res) => console.log(res.status, res.redirected, res.headers.get('x-a'), await res.text()),
    (error) => console.log(error.message, error.cause.code),
  );
  await say('/a');
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  await say('/a');
  await say('/p', { method: 'POST', body: 'x'.repeat(200_000) });
  await say('/204');
  await say('/moved');
  await say(url.replace('https', 'http') + '/a');
  process.exit();
});
`;

/** Global `fetch` to an HTTPS server of the project. Of a realm of its own: `fetch` is rifty's there. */
export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { ...pemKeys('agent1-key', 'agent1-cert'), 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
} satisfies ParityCase;
