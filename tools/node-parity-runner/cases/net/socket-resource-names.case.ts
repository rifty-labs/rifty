import type { ParityCase } from '../../src/types.ts';

// `process.getActiveResourcesInfo()` around connections of raw bytes, at a port and at a path.
export default {
  kind: 'http',
  code: `
const net = require('node:net');
const { getActiveResourcesInfo } = require('node:process'); // in-process the free process is the host's
const names = () => getActiveResourcesInfo().filter((name) => name !== 'Immediate' && name !== 'Timeout').sort();
const { stderr } = process; // net.js opens it as the first socket closes.
const own = names().length; // Node's own pipes
const lines = []; // Told at the end: a line opens one more.
const tell = (at) => {
  const now = names();
  now.splice(now.indexOf('PipeWrap'), own);
  lines.push(at + ' ' + now.join());
};
const run = (name, where) => new Promise((over) => {
  const server = net.createServer((peer) => peer.on('error', () => {}));
  server.listen(where, () => {
    tell(name + ' listens');
    const client = net.connect(server.address().port ? { port: server.address().port, host: '127.0.0.1' } : where);
    client.on('connect', () => setTimeout(() => {
      tell(name + ' connected');
      client.unref();
      tell(name + ' unref');
      client.ref();
      client.setTimeout(5000);
      tell(name + ' timed');
      client.destroy();
      setTimeout(() => {
        tell(name + ' closed');
        server.close(() => setTimeout(() => over(tell(name + ' over')), 0));
      }, 30);
    }, 30));
  });
});
run('port', 0).then(() => run('path', 'names.sock')).then(() => console.log(lines.join('\\n')));
`,
} satisfies ParityCase;
