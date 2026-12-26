import { runPrograms } from './run-programs.ts';

// Every source of callbacks: the domain its callback runs in, and who gets what that throws.
// Left out, known different: raw `net` data, an `AbortSignal`'s listener, a `MessagePort` (compat modules.md).
export default runPrograms({
  'callbacks.js': `
const domain = require('node:domain'), fs = require('node:fs'), http = require('node:http');
const zlib = require('node:zlib'), crypto = require('node:crypto'), dns = require('node:dns'), cp = require('node:child_process');
const { Readable, Writable, pipeline } = require('node:stream'), { promisify } = require('node:util'), readline = require('node:readline');
const log = (...a) => fs.writeSync(1, a.join(' ') + '\\n');
let next, current;
const d = domain.create(), other = domain.create();
d.on('error', (e) => { log(' d got', e.message, e.domainThrown); next(); });
other.on('error', (e) => { log(' other got', e.message); next(); });
process.on('uncaughtException', (e) => { log(' uncaught', e.message); next(); });
process.on('unhandledRejection', (e) => { log(' unhandled', e.message); next(); });
const at = () => (process.domain === d ? 'd' : process.domain === other ? 'other' : 'none');
const boom = (name) => () => { log(' ' + name, at()); throw new Error(name); };
// A promise job: what it throws and nobody handles is another case: rejections-to-process.case.ts.
const heard = (name) => () => { log(' ' + name, at()); next(); };
const s = http.createServer((req, res) => { req.resume(); res.end('body'); });
const sources = {
  readFile: () => fs.readFile(__filename, boom('readFile')),
  readFileError: () => fs.readFile('/none', boom('readFileError')),
  rename: () => fs.rename('/none', '/none2', boom('rename')),
  fsStreamData: () => fs.createReadStream(__filename).once('data', boom('fsStreamData')),
  fsStreamEnd: () => fs.createReadStream(__filename).on('end', boom('fsStreamEnd')).resume(),
  fsStreamError: () => fs.createReadStream('/none'),
  fsStreamErrorHeard: () => fs.createReadStream('/none').on('error', boom('fsStreamErrorHeard')),
  writeStream: () => fs.createWriteStream('written.txt').end('x', boom('writeStream')),
  gzip: () => zlib.gzip('x', boom('gzip')),
  gzipStream: () => { const z = zlib.createGzip(); z.on('data', () => {}).on('end', boom('gzipStream')); z.end('x'); },
  randomBytes: () => crypto.randomBytes(4, boom('randomBytes')),
  pbkdf2: () => crypto.pbkdf2('a', 'b', 1, 8, 'sha1', boom('pbkdf2')),
  lookup: () => dns.lookup('localhost', boom('lookup')),
  exec: () => cp.exec('node -v', boom('exec')),
  spawnClose: () => cp.spawn(process.execPath, ['-v']).on('close', boom('spawnClose')).stdout.resume(),
  spawnData: () => cp.spawn(process.execPath, ['-v']).stdout.once('data', boom('spawnData')),
  spawnMissing: () => cp.spawn('no-such-command'),
  pipeline: () => pipeline(Readable.from(['a']), new Writable({ write(c, e, cb) { cb(); } }), boom('pipeline')),
  readableData: () => Readable.from(['a']).on('data', boom('readableData')),
  writeCallback: () => new Writable({ write(c, e, cb) { setImmediate(cb); } }).write('x', boom('writeCallback')),
  transformError: () => new Writable({ write(c, e, cb) { cb(new Error('from write')); } }).write('x'),
  httpResponse: () => http.get({ port: s.address().port, agent: false }, boom('httpResponse')),
  httpData: () => http.get({ port: s.address().port, agent: false }, (r) => r.on('data', boom('httpData'))),
  httpEnd: () => http.get({ port: s.address().port, agent: false }, (r) => r.on('end', boom('httpEnd')).resume()),
  httpRefused: () => http.get({ host: '127.0.0.1', port: 1, agent: false }),
  httpListen: () => { const l = http.createServer(); l.listen(0, () => { l.close(); boom('httpListen')(); }); },
  httpRequest: () => { const l = http.createServer((req, res) => { res.end(); l.close(); boom('httpRequest')(); }); l.listen(0, () => other.run(() => http.get({ port: l.address().port, agent: false }, (r) => r.resume()))); },
  httpRequestEnd: () => { const l = http.createServer((req, res) => { req.on('end', () => { res.end(); l.close(); boom('httpRequestEnd')(); }).resume(); }); l.listen(0, () => other.run(() => http.get({ port: l.address().port, agent: false }, (r) => r.resume()))); },
  readline: () => readline.createInterface({ input: Readable.from(['a\\n']) }).on('line', boom('readline')),
  fetchBody: () => promisify(fs.readFile)(__filename).then(heard('fetchBody')),
  fsPromises: () => fs.promises.readFile(__filename).then(heard('fsPromises')),
  asyncFunction: async () => { await fs.promises.stat(__filename); heard('asyncFunction')(); },
  interval: () => { const t = setInterval(() => { clearInterval(t); boom('interval')(); }, 1); },
  timersPromises: () => require('node:timers/promises').setTimeout(1).then(heard('timersPromises')),
};
const names = Object.keys(sources);
const run = () => {
  const name = names.shift();
  if (!name) { s.close(); return; }
  log(name);
  let done = false;
  const mine = (next = () => { if (current !== mine) return; if (!done) { done = true; setTimeout(run, 10); } });
  current = mine;
  domain._stack.length = 0; process.domain = domain.active = null;
  d.run(sources[name]);
};
s.listen(0, run);
`,
});
