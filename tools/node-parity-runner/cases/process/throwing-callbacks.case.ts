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
