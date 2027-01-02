/** Programs of `no-coi-child-servers.spec.ts`: one process listens, another asks. */
const ASK = `const http = require('node:http');
const ask = (path, tries = 100) => new Promise((done) => {
  http.get('http://localhost:' + PORT + path, (r) => {
    let body = ''; r.on('data', (d) => { body += d; }); r.on('end', () => done(r.statusCode + ' ' + body));
  }).on('error', (e) => {
    if (tries === 0 || e.code !== 'ECONNREFUSED') return done(e.code);
    setTimeout(() => ask(path, tries - 1).then(done), 100);
  });
});
`;
const ask = (port: number) => ASK.replace('PORT', String(port));
/** Runs a child whose first output says it listens, then \`talk\`s to it. */
const parent = (port: number, start: string, talk: string) => `${ask(port)}
const { spawn, fork } = require('node:child_process');
const child = ${start};
child.stderr.on('data', (d) => process.stderr.write(d));
child.stdout.once('data', async (d) => { console.log('child: ' + String(d).trim()); ${talk} });
child.on('close', (code, signal) => console.log('child ended', code, signal));
`;
/** Runs a server child that closes itself; prints HTTP replies before the child's close output. */
const closingParent = (port: number, server: string, talk: string) => `${ask(port)}
const { spawn } = require('node:child_process');
const child = spawn('node', ['${server}']);
let rest = '';
child.stderr.on('data', (d) => process.stderr.write(d));
child.stdout.on('data', (d) => { rest += d; });
const closed = new Promise((done) => child.on('close', (code, signal) => done([code, signal])));
child.stdout.once('data', async (d) => {
  console.log('child: ' + String(d).trim());
  ${talk}
  const [code, signal] = await closed;
  console.log('child ended', code, signal);
  process.stdout.write(rest);
});
`;

export const childServerFiles: Readonly<Record<string, string>> = {
  'server.js': `const http = require('node:http');
http.createServer((q, s) => s.end('from ' + q.url)).listen(4571, () => console.log('listening'));`,
  'client.js': `${ask(4571)}ask('/client').then((r) => console.log(r));`,
  // Closes after its reply is out.
  'closing-server.js': `const http = require('node:http');
const server = http.createServer((q, s) => {
  s.end('from ' + q.url);
  if (q.url === '/close') setTimeout(() => server.close(() => console.log('closed')), 1000);
}).listen(4572, () => console.log('listening'));
process.on('exit', (code) => console.log('exit', code));`,
  // Closes with its reply given, then with one still to give.
  'closing-now-server.js': `const http = require('node:http');
const server = http.createServer((q, s) => {
  const late = q.url === '/late';
  if (!late) s.end('from ' + q.url);
  server.close(() => console.log('closed'));
  if (late) setTimeout(() => s.end('from ' + q.url), 300);
}).listen(4575, () => console.log('listening'));
process.on('exit', (code) => console.log('exit', code));`,
  'net-server.js': `const net = require('node:net');
const server = net.createServer((s) => {
  s.end('HTTP/1.1 200 OK\\r\\nContent-Length: 3\\r\\nConnection: close\\r\\n\\r\\nnet');
}).listen(4573, () => console.log('listening'));`,
  'fork-server.js': `const http = require('node:http');
const server = http.createServer((q, s) => s.end('from ' + q.url));
server.listen(4574, () => process.send('ready'));
process.on('message', () => server.close(() => process.disconnect()));`,
  // The child serves until it is killed.
  'spawn.cjs': parent(
    4571,
    "spawn('node', ['server.js'])",
    "console.log(await ask('/a')); await new Promise((r) => setTimeout(r, 1000)); console.log(await ask('/b')); child.kill();",
  ),
  // The child ends by itself once its server closed.
  'close.cjs': closingParent(
    4572,
    'closing-server.js',
    "console.log(await ask('/a')); console.log(await ask('/close'));",
  ),
  ...Object.fromEntries(
    ['now', 'late'].map((path) => [
      `close-${path}.cjs`,
      closingParent(4575, 'closing-now-server.js', `console.log(await ask('/${path}'));`),
    ]),
  ),
  'net.cjs': parent(
    4573,
    "spawn('node', ['net-server.js'])",
    "console.log(await ask('/a')); child.kill();",
  ),
  'fork.cjs': `${parent(4574, "fork('./fork-server.js', [], { silent: true })", '')}
child.on('message', async (m) => { console.log(m, await ask('/fork')); child.send('stop'); });`,
  // A test's fake clock in place of the timers, from the child's first word to its end.
  'clock.cjs': parent(
    4571,
    "spawn('node', ['server.js'])",
    `for (const where of [globalThis, require('node:timers')])
    for (const name of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate'])
      where[name] = () => ({ ref() {}, unref() {} });
  globalThis.queueMicrotask = () => {};
  Date.now = performance.now = () => 0;
  require('node:fs').writeFileSync('stamped', '');
  console.log('stamped', require('node:fs').statSync('stamped').mtimeMs > 0);
  console.log(await ask('/a'), await ask('/b'));
  const answer = await new Promise((done) => {
    const socket = require('node:net').connect(4571, () => socket.write('GET /net HTTP/1.1\\r\\nHost: a\\r\\nConnection: close\\r\\n\\r\\n'));
    let text = ''; socket.on('data', (part) => { text += part; }).on('close', () => done(text));
  });
  console.log(answer.split('\\r\\n')[0], answer.includes('from /net'));
  http.get('http://localhost:4570').on('error', (e) => { console.log(e.code); child.kill(); });`,
  ),
  // `exit()` beside a child that still serves; on Node the child follows its closed channel.
  'left-server.js': `require('node:http').createServer((q, s) => s.end('from ' + q.url))
  .listen(4576, () => process.send('ready'));
process.on('disconnect', () => process.exit());`,
  'exit.cjs': `${ask(4576)}
require('node:child_process').fork('./left-server.js').on('message', async () => {
  console.log(await ask('/exit'));
  process.exit(3);
});`,
  // A page and the request's headers arrive as they were sent: no browser is between the two.
  'html-server.js': `const http = require('node:http');
http.createServer((q, s) => {
  const page = '<!doctype html><title>t</title><p>' + q.headers['accept-encoding'];
  s.setHeader('content-type', 'text/html; charset=utf-8');
  s.setHeader('content-length', Buffer.byteLength(page));
  s.end(page);
}).listen(4578, () => console.log('listening'));`,
  'html.cjs': `const { spawn } = require('node:child_process');
const child = spawn('node', ['html-server.js']);
child.stdout.once('data', () => {
  const headers = { 'accept-encoding': 'gzip, br' };
  require('node:http').get({ port: 4578, path: '/', headers }, (r) => {
    let body = ''; r.on('data', (d) => { body += d; });
    r.on('end', () => { console.log('from /', r.headers['content-length'], body); child.kill(); });
  });
});
child.on('close', (code, signal) => console.log('child ended', code, signal));`,
  // A server two processes down. A killed one's port is free once its `'close'` comes: its parent
  // binds it there, and again, with no retry.
  'middle.js': `${ask(4579)}
const { spawn } = require('node:child_process');
const rounds = 5;
const round = (n) => {
  const child = spawn('node', ['deep-server.js']);
  child.stderr.pipe(process.stderr);
  child.stdout.once('data', async () => {
    console.log(n, await ask('/middle')); process.send(n);
    process.once('message', () => child.kill(n % 2 ? 'SIGTERM' : 'SIGKILL'));
  });
  child.on('close', (code, signal) => {
    const again = http.createServer();
    again.on('error', (e) => { console.log(n, signal, e.code); process.exit(1); });
    again.listen(4579, () => again.close(() => {
      console.log(n, signal, 'free');
      if (n < rounds) round(n + 1); else process.disconnect();
    }));
  });
};
round(1);`,
  'deep-server.js': `require('node:http').createServer((q, s) => s.end('from ' + q.url))
  .listen(4579, () => console.log('listening'));`,
  'deep.cjs': `${ask(4579)}
const middle = require('node:child_process').fork('./middle.js');
middle.on('message', async (n) => { console.log(n, await ask('/top')); middle.send('kill'); });
middle.on('close', (code) => console.log('middle ended', code));`,
  // The server is the parent's, the child asks.
  'parent-server.cjs': `const http = require('node:http');
const server = http.createServer((q, s) => s.end('from ' + q.url));
server.listen(4571, () => {
  const child = require('node:child_process').spawn('node', ['client.js'], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.on('data', (d) => console.log('child: ' + String(d).trim()));
  child.on('close', (code) => { console.log('child ended', code); server.close(); });
});`,
};
