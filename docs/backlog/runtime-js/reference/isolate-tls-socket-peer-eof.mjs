// From the repository root: pnpm exec tsx <this file> node|rifty
// Node's `tls.TLSSocket`, or the isolate host's (no node-crypto.wasm), over a stream of the program's.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (path) => import(pathToFileURL(resolve('packages', path)).href);
async function classes() {
  if (process.argv[2] === 'node')
    return { ...(await import('node:stream')), ...(await import('node:tls')) };
  const { Duplex } = await load('io/src/index.ts');
  await load('runtime-js/src/builtins/index.ts');
  const { lateMembers } = await load('runtime-js/src/builtins/node-members/index.ts');
  return { Duplex, ...lateMembers((all) => all.tls, 'TLSSocket') };
}
const { Duplex, TLSSocket } = await classes();

const run = async (label, ended, act) => {
  const under = new Duplex({
    read() {
      if (ended) this.push(null);
    },
    write: (_chunk, _encoding, done) => done(),
  });
  const seen = [];
  const socket = new TLSSocket(under);
  for (const event of ['finish', 'end', 'close']) socket.on(event, () => seen.push(event));
  socket.on('error', (error) => seen.push(`error: ${error.message.slice(0, 45)}`));
  act(socket);
  await new Promise((ok) => setTimeout(ok, 1500));
  return `${label} ${JSON.stringify(seen)} destroyed ${socket.destroyed}`;
};
const lines = await Promise.all([
  run('ended stream, nothing called', true, () => {}),
  run('ended stream, end()', true, (socket) => socket.end()),
  run('ended stream, resume(), end()', true, (socket) => socket.resume().end()),
  run('open stream, end()', false, (socket) => socket.end()),
]);
console.log(lines.join('\n'));
process.exit(0);
