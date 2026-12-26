/**
 * Three npm packages that need `node:domain`: gulp 5 (a task's error, whatever threw it), hapi 16 (a
 * request handler's error is its 500) and raven 2 (a report's context follows the request). What they
 * print is Node v24.16.0's (`no-coi/no-coi-domain-packages.spec.ts` runs both).
 */
export const DOMAIN_LOCK = 'e2e-domain';

export const DOMAIN_FILES: Readonly<Record<string, string>> = {
  'gulpfile.js': `const gulp = require('gulp');
const { src, dest, series, parallel } = gulp;
const { Transform } = require('node:stream');
const { rm } = require('node:fs/promises');

const upper = () => new Transform({
  objectMode: true,
  transform(file, encoding, done) {
    file.contents = Buffer.from(file.contents.toString().toUpperCase());
    done(null, file);
  },
});
// Parallel tasks end in any order: the second to be named ends second.
const first = new Promise((ended) => gulp.on('stop', ({ name }) => name === 'js' && ended()));
const after = () => new Transform({
  objectMode: true,
  transform(file, encoding, done) { first.then(() => done(null, file)); },
});
const clean = () => rm('dist', { recursive: true, force: true });
const js = () => src('src/**/*.js').pipe(upper()).pipe(dest('dist'));
const css = () => src('src/*.css', { sourcemaps: true }).pipe(after()).pipe(dest('dist', { sourcemaps: '.' }));
exports.build = series(clean, parallel(js, css));
exports.breaks = series(clean, (done) => { setTimeout(() => { throw new Error('from a timer'); }, 5); });
exports.missing = () => src('missing.js').pipe(dest('dist'));
`,
  'src/app.js': "require('./lib/greet');\n",
  'src/lib/greet.js': "console.log('hello');\n",
  'src/site.css': 'body { color: red }\n',
  'service.cjs': `const Hapi = require('hapi');
const http = require('node:http');
const fs = require('node:fs');
const server = new Hapi.Server({ debug: false });
server.connection({ port: 0, host: '127.0.0.1' });
const handlers = {
  '/ok': (request, reply) => reply('ok'),
  '/throw': () => { throw new Error('throw'); },
  '/timer': () => { setTimeout(() => { throw new Error('timer'); }, 5); },
  '/immediate': () => { setImmediate(() => { throw new Error('immediate'); }); },
  '/tick': () => { process.nextTick(() => { throw new Error('tick'); }); },
  '/promise': () => { Promise.reject(new Error('promise')); },
  '/rejected': () => { new Promise((_, reject) => setTimeout(reject, 5, new Error('rejected'))); },
  '/async': () => { (async () => { await fs.promises.readFile('missing'); })(); },
  '/file': () => { fs.readFile('missing', (error) => { throw error; }); },
  '/request': () => { get('/ok', () => { throw new Error('request'); }); },
  '/body': () => { get('/ok', (res) => res.on('data', () => { throw new Error('body'); })); },
};
for (const [path, handler] of Object.entries(handlers)) server.route({ method: 'GET', path, handler });
server.on('request-error', (request, error) => console.log('error', request.path, error.message));
const get = (path, heard) => http.get({ port: server.info.port, host: '127.0.0.1', path, agent: false }, heard);
const ask = (path) => new Promise((resolve) => get(path, (res) => {
  let text = '';
  res.setEncoding('utf8').on('data', (chunk) => { text += chunk; }).on('end', () => resolve(res.statusCode + ' ' + text));
}));
server.start(async () => {
  for (const path of [...Object.keys(handlers), '/ok']) console.log(path, await ask(path));
  server.stop({ timeout: 1 }, () => console.log('stopped'));
});
`,
  'report.cjs': `const Raven = require('raven');
const sent = [];
const keep = (data) => { sent.push((data.message ?? data.exception[0].value) + ' ' + (data.tags.request ?? '-')); return false; };
Raven.config('https://key:secret@sentry.example/1', { shouldSendCallback: keep }).install((error) => {
  console.log(sent.join(', '), '/', String(error));
});
const serve = (request, ms) => Raven.context(() => {
  Raven.setContext({ tags: { request } });
  setTimeout(() => {
    Raven.captureMessage('timer');
    setImmediate(() => process.nextTick(() => Raven.captureMessage('tick')));
  }, ms);
});
serve('a', 30);
serve('b', 5);
setTimeout(() => {
  Raven.captureMessage('outside');
  Raven.context(() => {
    Raven.setContext({ tags: { request: 'c' } });
    setTimeout(() => { throw new Error('boom'); }, 1);
  });
}, 80);
`,
};

const FAILED =
  '{"message":"An internal server error occurred","statusCode":500,"error":"Internal Server Error"}';
const broken = (path: string, message: string) =>
  `error ${path} Uncaught error: ${message}\n${path} 500 ${FAILED}\n`;

const MISSING = "ENOENT: no such file or directory, open 'missing'";

/** What the terminal runs: the exit code and output as {@link plainOutput} gives it. */
export const DOMAIN_RUNS: readonly (readonly [line: string, exitCode: number, output: string])[] = [
  [
    'npx gulp build',
    0,
    `Using gulpfile gulpfile.js
Starting 'build'...
Starting 'clean'...
Finished 'clean' after T
Starting 'js'...
Starting 'css'...
Finished 'js' after T
Finished 'css' after T
Finished 'build' after T
`,
  ],
  [
    'cat dist/app.js dist/lib/greet.js dist/site.css',
    0,
    "REQUIRE('./LIB/GREET');\nCONSOLE.LOG('HELLO');\nbody { color: red }\n/*# sourceMappingURL=site.css.map */\n",
  ],
  [
    'npx gulp breaks',
    1,
    `Using gulpfile gulpfile.js
Starting 'breaks'...
Starting 'clean'...
Finished 'clean' after T
Starting '<anonymous>'...
'<anonymous>' errored after T
Error: from a timer
'breaks' errored after T
`,
  ],
  [
    'npx gulp missing',
    1,
    `Using gulpfile gulpfile.js
Starting 'missing'...
'missing' errored after T
Error: File not found with singular glob: missing.js (if this was purposeful, use \`allowEmpty\` option)
`,
  ],
  [
    'node service.cjs',
    0,
    `/ok 200 ok
${broken('/throw', 'throw')}${broken('/timer', 'timer')}${broken('/immediate', 'immediate')}${broken('/tick', 'tick')}${broken('/promise', 'promise')}${broken('/rejected', 'rejected')}${broken('/async', MISSING)}${broken('/file', MISSING)}${broken('/request', 'request')}${broken('/body', 'body')}/ok 200 ok
stopped
`,
  ],
  [
    'node report.cjs',
    0,
    'timer b, tick b, timer a, tick a, outside -, Error: boom - / Error: boom\n',
  ],
];

/**
 * stdout and stderr without what no two runs share: gulp's clock, its durations, the project's
 * directory and the stack under an error's message.
 */
export const plainOutput = (text: string, cwd: string): string =>
  text
    .replaceAll(`${cwd}/`, '')
    .replaceAll(/^(?:\[\d\d:\d\d:\d\d\]|Timestamp \{ now: \S+ \}) /gmu, '')
    .replaceAll(/^Using gulpfile .*\//gmu, 'Using gulpfile ')
    .replaceAll(/after [\d.]+ (?:ms|μs|s)$/gmu, 'after T')
    .replaceAll(/^ {4}at .*\n/gmu, '');
