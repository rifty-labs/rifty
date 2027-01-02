// pnpm --filter @riftydev/isolate-host build, then from the repository root: node <this file>
// The same program in Node (a child `node -e`) and in a V8 isolate (`runCode` of packages/isolate-host/dist, the isolate's
// main process): `new tls.TLSSocket(stream)` over a Duplex of the program's; the stream destroyed, or `socket.end()`.
// Events seen in 1.5 s; `under finish`: the Duplex's own 'finish'.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const guest = `
const { Duplex } = require('stream'); const { TLSSocket } = require('tls');
const run = async (label, act) => {
  const seen = []; const under = new Duplex({ read() {}, write: (c, e, done) => done() });
  under.on('finish', () => seen.push('under finish')); under.on('error', () => {});
  const s = new TLSSocket(under);
  for (const e of ['finish', 'end', 'close']) s.on(e, () => seen.push(e));
  s.on('error', (e) => seen.push('error ' + e.message.slice(0, 45)));
  act(s, under); await new Promise((ok) => setTimeout(ok, 1500));
  return label + ' ' + JSON.stringify(seen) + ' destroyed ' + s.destroyed;
};
Promise.all([run('under.destroy()', (s, u) => u.destroy()), run('under.destroy(error)', (s, u) => u.destroy(new Error('x'))), run('socket.end()', (s) => s.end())])
  .then((l) => { console.log(l.join('\\n')); process.exit(0); });`;
const { runCode } = await import(
  pathToFileURL(resolve('packages/isolate-host/dist/index.js')).href
);
const n = spawnSync(process.execPath, ['-e', guest], { encoding: 'utf8' });
console.log(`== node\n${n.stdout}${n.stderr}`);
const r = await runCode(guest);
console.log(`== isolate exit ${r.exitCode}\n${r.stdout}${r.stderr}`);
