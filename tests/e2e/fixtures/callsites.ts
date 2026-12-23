/**
 * Packages that find the calling module through CallSites (ADR-0638), and jiti, which compiles a
 * TypeScript config through `vm.runInThisContext` with `displayErrors: false`.
 * The output is Node v24.16.0's: `no-coi/no-coi-callsites.spec.ts` runs `main.js` in both.
 * The tree: `tests/registry-locks/e2e-callsites`.
 */
export const CALLSITES_LOCK = 'e2e-callsites';

export const CALLSITES_FILES: Readonly<Record<string, string>> = {
  'lib/who.js': `const path = require('path');
const caller = require('get-caller-file');
const callsites = require('callsites');
module.exports = () => [caller(), callsites()[1].getFileName()].map((file) => path.relative(process.cwd(), file));
`,
  'lib/counter.js': `module.exports = { n: 0 };
`,
  'lib/old.js': `const deprecate = require('depd')('app');
exports.run = deprecate.function(function run() { return 1; }, 'run() is gone');
`,
  'lib/transport.js': `const { Writable } = require('stream');
module.exports = ({ tag }) => new Writable({
  write(chunk, _, done) { console.log(tag, String(chunk).trim()); done(); },
});
`,
  'cfg.ts': `import { join } from 'node:path';
import who from './lib/who';
enum Port { dev = 3000 }
export default { port: Port.dev as number, out: join('a', 'b'), from: who() };
`,
  'app.ts': `import cfg from './cfg';
console.log('jiti app', cfg.port, process.argv.slice(2).join());
`,
  'main.js': `console.log('caller', require('./lib/who')().join(' '));
const fresh = require('import-fresh');
console.log('fresh', fresh('./lib/counter') !== fresh('./lib/counter'));
process.on('deprecation', (e) => {
  const site = e.stack.split('\\n').find((line) => line.includes('main.js'));
  console.log('depd', e.message, site !== undefined);
});
require('./lib/old').run();
console.log('jiti', JSON.stringify(require('jiti').createJiti(__filename)('./cfg.ts').default));
`,
  'log.js': `const pino = require('pino');
const quiet = { base: null, timestamp: false };
const log = (message, target) => {
  const transport = pino.transport(target);
  pino(quiet, transport).info(message);
  transport.on('ready', () => {
    transport.ref();
    transport.end();
  });
};
log('by path', { target: './lib/transport.js', options: { tag: 'own' } });
log('by name', { target: 'pino-pretty', options: { colorize: false } });
`,
};

export const CALLSITES_OUTPUT = `caller main.js main.js
fresh true
depd run() is gone true
jiti {"port":3000,"out":"a/b","from":["cfg.ts","cfg.ts"]}
`;

/** `npx jiti app.ts x`. */
export const JITI_LINE = 'jiti app 3000 x';

/**
 * `log.js`: two pino transports, each in its own worker thread, so in no order (COI: they share
 * memory). NOT covered here: the usual form without `transport.end()`, whose last line can be lost.
 * Its red program is in backlog `worker-thread-fd-writes-bypass-capture`.
 */
export const LOG_LINES = ['own {"level":30,"msg":"by path"}', 'INFO: by name'];
