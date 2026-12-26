/**
 * Packages that find the calling module through CallSites (ADR-0638). Expected: live Node v24.16.0
 * over the same lock, `tests/registry-locks/bu-callsites`.
 */
export const callsitesFiles: Readonly<Record<string, string>> = {
  'lib/who.js': `const path = require('path');
const caller = require('get-caller-file');
const callsites = require('callsites');
const parent = require('parent-module');
module.exports = () => [caller(), callsites()[1].getFileName(), parent()].map((file) => path.basename(file));
`,
  'lib/counter.js': 'module.exports = { n: 0 };\n',
  'lib/old.js': `const deprecate = require('depd')('app');
exports.run = deprecate.function(function run() { return 1; }, 'run() is gone');
`,
  'main.js': `console.log('caller', require('./lib/who')().join(' '));
const fresh = require('import-fresh');
console.log('fresh', fresh('./lib/counter') !== fresh('./lib/counter'));
process.on('deprecation', (e) => {
  const site = e.stack.split('\\n').find((line) => /(main|service)[.]m?js/.test(line));
  console.log('depd', e.message, site.replace(/^.*[/]|[)]$/g, ''));
});
require('./lib/old').run();
import('./service.mjs').then((service) => new service.default().stop());
`,
  'service.mjs': `import {
  run,
} from './lib/old.js';

export default class Service {
  stop() { return [1].map(() => run())[0]; }
}
`,
  'log.js': `const pino = require('pino');
pino({ transport: { target: 'pino-pretty', options: { colorize: false, ignore: 'pid,hostname,time' } } }).info('by name');
`,
  'server.js': `const app = require('fastify')({
  logger: { transport: { target: 'pino-pretty', options: { colorize: false, ignore: 'pid,hostname,time' } } },
});
app.get('/', () => 'ok');
app.inject('/').then(({ body }) => console.log('body', body));
`,
};

export const CALLSITES_OUTPUT = `caller main.js main.js main.js
fresh true
depd run() is gone main.js:8:22
depd run() is gone service.mjs:6:33
`;

/** Lines that start a transport in a thread, and what they print, in any order. */
export const LOG_RUNS: readonly (readonly [line: string, texts: readonly string[]])[] = [
  ['node log.js', ['INFO: by name']],
  [
    'node server.js',
    [
      'body ok',
      'INFO: incoming request',
      '"url": "/"',
      'INFO: request completed',
      '"statusCode": 200',
    ],
  ],
];
