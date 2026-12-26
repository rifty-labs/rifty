import { runPrograms } from '../domain/run-programs.ts';

// A callback's throw is uncaught once, before what the callback queued, and its caller goes on.
const program = (body: string): string => `
const { writeSync } = require('node:fs');
const say = (...parts) => writeSync(1, parts.join(' ') + '\\n');
process.on('uncaughtException', (e, origin) => say('uncaught', e.message, origin));
process.on('unhandledRejection', (e) => say('unhandled', e.message));
const boom = () => {
  say('called');
  process.nextTick(() => say('tick'));
  Promise.resolve().then(() => say('job'));
  throw new Error('boom');
};
${body}
`;

export default runPrograms({
  'fs.js': program("require('node:fs').stat('.', boom);"),
  'child-output.js': program(
    // `once`: Node's `-v` comes in one read or in two.
    "require('node:child_process').spawn(process.execPath, ['-v']).stdout.once('data', boom).on('end', () => say('end'));",
  ),
  'http-response.js': program(`const http = require('node:http');
const server = http.createServer((req, res) => res.end('body')).listen(0, () => {
  http.get({ port: server.address().port, agent: false }, (res) => { server.close(); res.resume(); boom(); });
});`),
  // The body's first chunk: a response goes on; a request stops, and what hears the error can reply.
  'http-first-data.js': program(`const http = require('node:http');
const hear = (name, message, done) => message
  .on('data', (chunk) => { say(name, chunk); if (String(chunk) === 'one') throw new Error(name); })
  .on('aborted', () => say(name, 'aborted')).on('error', (e) => say(name, e.message))
  .on('end', () => say(name, 'end')).on('close', () => { say(name, 'close', message.complete); done?.(); });
let sorry = () => {};
process.on('uncaughtException', () => sorry());
const server = http.createServer((req, res) => {
  if (req.url === '/two') { res.write('one'); setTimeout(() => res.end('two'), 20); return; }
  if (req.url === '/one') { res.end('one'); return; }
  const reply = () => { say('reply'); sorry = () => {}; setTimeout(() => res.end('sorry'), 5); };
  if (req.url === '/upload') { sorry = reply; hear('request', req); return; }
  const d = require('node:domain').create(); // one a request, as in Node's documentation
  d.on('error', (e) => { say('domain', e.message); reply(); });
  d.run(() => hear('request in a domain', req));
}).listen(0, () => {
  const { port } = server.address();
  const call = (path, body) => new Promise((resolve) => {
    http.request({ port, path, agent: false, method: 'POST' }, (res) => hear(path, res, resolve)).end(body);
  });
  call('/one').then(() => call('/two')).then(() => call('/upload', 'one')).then(() => call('/domain', 'one')).then(() => server.close());
});`),
  // A request whose listeners the program takes away as it begins to read.
  'http-removed-listeners.js': program(`const http = require('node:http');
const forms = {
  '/all': (req) => { req.on('data', () => say('first')); req.removeAllListeners(); req.on('data', (chunk) => say(chunk)); },
  '/resume': (req) => { req.on('data', (chunk) => say(chunk)); req.removeAllListeners('resume'); },
  '/dump': (req) => { req.removeAllListeners(); req.resume(); },
};
const server = http.createServer((req, res) => {
  forms[req.url](req);
  req.on('end', () => { say(req.url, 'end'); res.end(); });
}).listen(0, async () => {
  for (const path of Object.keys(forms)) for (const wait of [0, 20]) await new Promise((resolve) => {
    const req = http.request({ port: server.address().port, path, agent: false, method: 'POST' }, (res) => res.resume().on('end', resolve));
    req.flushHeaders();
    setTimeout(() => req.end('body'), wait);
  });
  server.close();
});`),
  // A body's later chunk, told from where the transport delivers it: uncaught too, and the message ends.
  'http-data.js': program(`const http = require('node:http');
const server = http.createServer((req, res) => {
  res.write('one');
  setTimeout(() => res.end('two'), 20);
}).listen(0, () => {
  http.get({ port: server.address().port, agent: false }, (res) => {
    res.on('data', (chunk) => { say('data', chunk); if (String(chunk) === 'two') throw new Error('data'); });
    res.on('error', (e) => say('error', e.message)).on('close', () => { say('close'); server.close(); });
  }).on('error', () => {});
});`),
  'http-upload.js': program(`const http = require('node:http');
const server = http.createServer((req, res) => {
  req.on('data', (chunk) => { say('data', chunk); if (String(chunk) === 'two') throw new Error('upload'); });
  req.on('error', (e) => say('error', e.message)).on('close', () => { say('close'); res.end('sorry'); server.close(); });
}).listen(0, () => {
  const req = http.request({ port: server.address().port, agent: false, method: 'POST' }, (res) => res.resume()).on('error', () => {});
  req.write('one');
  setTimeout(() => req.write('two'), 20);
  setTimeout(() => req.end('three'), 40);
});`),
  // The client hears of it only from what the program answers later.
  'http-handler.js': program(`const http = require('node:http');
const server = http.createServer((req, res) => {
  setTimeout(() => { res.end('later'); server.close(); }, 5);
  // Without a tick or a promise job: rifty reports after those (compat http.md).
  throw new Error('handler');
}).listen(0, () => {
  http.get({ port: server.address().port, agent: false }, (res) => {
    res.setEncoding('utf8').on('data', (text) => say(res.statusCode, text));
  });
});`),
});
