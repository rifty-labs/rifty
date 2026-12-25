/** The `node` lines of ordinary projects: an env file, a preload, `NODE_OPTIONS`, `--check`, a `#!`
 * line with options, one-liners over builtin modules, and the options children start with. */
export const COMMAND_LINE_FILES: Readonly<Record<string, string>> = {
  'package.json':
    '{"name":"command-line","imports":{"#db":{"development":"./dev.js","default":"./prod.js"}}}\n',
  '.env': '# service\nPORT=4000\nexport NAME="my app" # quoted\nLOG=info\n',
  '.env.local': "NAME='local'\n",
  '.env.preload': 'NODE_OPTIONS="-r ./instrument.js"\n',
  'app.js': `const { PORT, NAME, LOG } = process.env;
console.log(PORT, NAME, LOG, globalThis.instrumented, process.execArgv.join(' '), process.argv.slice(2));
`,
  'instrument.js': "globalThis.instrumented = require('./package.json').name;\n",
  'db.js': "console.log(require('#db'));\n",
  'dev.js': "module.exports = 'dev';\n",
  'prod.js': "module.exports = 'prod';\n",
  'broken.js': "const http = require('http');\nconst port = ;\n",
  'open.js': 'function serve() {\n  if (process.env.PORT) {\n}\n',
  'tracing.mjs': `import { hostname } from 'node:os';
await new Promise((resolve) => setTimeout(resolve, 5));
globalThis.instrumented = typeof hostname();
`,
  'old.js': "require('util').deprecate(() => console.log('ran'), 'old call', 'DEP0998')();\n",
  'warn.js': `process.emitWarning('old call', 'DeprecationWarning', 'DEP0999');
console.log(process.noDeprecation, process.listenerCount('warning'));
`,
  'mapped.js': `require('child_process').fork('./app.js', ['forked'], { execArgv: [] })
  .on('exit', (code) => console.log('fork', code));
`,
  // Source maps on: by the program, by a Worker's option, in a Worker of that one.
  'threads.js': `const { Worker, isMainThread, workerData } = require('worker_threads');
process.setSourceMapsEnabled(true);
console.log(String(isMainThread), String(process.sourceMapsEnabled));
const next = { workerData: 'inner', execArgv: ['--enable-source-maps'] };
if (workerData !== 'inner') new Worker(__filename, isMainThread ? { ...next, workerData: 'outer' } : next);
`,
  // What `v8flags` (gulp, babel-node) reads.
  'v8flags.js': `const node = Array.from(process.allowedNodeEnvironmentFlags);
require('child_process').execFile(process.execPath, ['--v8-options'], (error, text) => {
  const v8 = text.slice(text.indexOf('\\nOptions:')).match(/^ +--[\\w-]+/gm);
  console.log(error, node.length, v8.length, v8[0], v8.at(-1));
});
`,
  tool: "#!/usr/bin/env -S node --no-warnings -r ./instrument.js\nrequire('./app.js');\n",
  'parent.js': `const { fork, spawn } = require('child_process');
const env = { ...process.env, NODE_OPTIONS: '--no-deprecation -r ./instrument.js' };
fork('./app.js', ['forked'], { execArgv: ['--env-file=.env'] }).on('exit', (code) => {
  console.log('fork', code);
  spawn('node', ['app.js', 'spawned'], { env, stdio: 'inherit' }).on('exit', (code) => {
    console.log('spawn', code);
    spawn(process.execPath, ['--bogus', 'app.js']).on('exit', (code) => console.log('refused', code));
  });
});
`,
  // A preload that is not there; the frames under the error are not compared.
  'untraced.js': `let err = '';
const child = require('child_process').spawn('node', ['--import', './tracing.js', 'app.js']);
child.stderr.on('data', (data) => { err += data; });
child.on('close', (code) => console.log(code, err.replaceAll(__dirname, '').match(/^\\w*Error.*$/m)[0]));
`,
};

const SOURCE_MAPS = 'rifty: --enable-source-maps: stack traces are not mapped yet';
/** Lines that ask for what a program runs without: Node's result, and these lines told. */
export const UNDELIVERED_LINES: ReadonlyMap<string, readonly string[]> = new Map([
  ['NODE_OPTIONS="--max-old-space-size=4096 --enable-source-maps" node app.js', [SOURCE_MAPS]],
  [
    'node --enable-source-maps --cpu-prof --cpu-prof-dir=prof app.js',
    [SOURCE_MAPS, 'rifty: --cpu-prof: no profile is written yet'],
  ],
  [
    'NODE_OPTIONS=--experimental-vm-modules node app.js',
    ['rifty: --experimental-vm-modules: vm.SourceTextModule is not implemented'],
  ],
  ['node --expose-gc app.js', ['rifty: --expose-gc: gc is not defined']],
  // A process's own setting is not the next one's: on no-COI both run in one realm.
  [
    'node -e "process.setSourceMapsEnabled(false)" && node --enable-source-maps -p process.sourceMapsEnabled',
    [SOURCE_MAPS],
  ],
  // The parent and its child.
  ['NODE_OPTIONS=--enable-source-maps node mapped.js', [SOURCE_MAPS, SOURCE_MAPS]],
]);

/** What rifty tells of itself, apart from the program's own output. */
export function splitTold(out: string): { readonly told: readonly string[]; readonly out: string } {
  const told: string[] = [];
  const rest = out.replace(/^(rifty: .*?)\r?\n/gmu, (_, line: string) => {
    told.push(line);
    return '';
  });
  return { told, out: rest };
}

export const COMMAND_LINES: readonly string[] = [
  'node --env-file=.env app.js one --two',
  'node --env-file .env --env-file=.env.local app.js',
  'NAME=shell node --env-file=.env --env-file-if-exists=.env.local app.js',
  'node --env-file=.env.nope app.js',
  // Before the first preload: on no-COI its global stays for the lines after it.
  ...UNDELIVERED_LINES.keys(),
  'node --env-file=.env.preload app.js',
  'NODE_OPTIONS="--max-old-space-size=4096 --require ./instrument.js" node app.js',
  'NODE_OPTIONS=--bogus node app.js',
  'node -r ./instrument.js --max-old-space-size=4096 --no-warnings app.js',
  'node -C development db.js',
  'node --import ./tracing.mjs --env-file=.env app.js',
  'NODE_OPTIONS="--import ./tracing.mjs" node app.js',
  'node --import=./tracing.mjs -p instrumented',
  'node untraced.js',
  'node db.js',
  'node --check app.js && echo compiles',
  'node --check broken.js',
  'node --check open.js',
  'node --no-deprecation warn.js',
  'node --no-deprecation old.js',
  'node --disable-warning=DEP0999 warn.js',
  'node --bogus app.js',
  'node --help',
  'node -h | head -n 4',
  'node -r ./instrument.js --help',
  'node --v8-options | tail -n 3',
  'node v8flags.js',
  './tool x',
  "node -p \"path.join(os.EOL.length + '', 'b')\"",
  "node -e \"fs.writeFileSync('out.txt', 'x'); console.log(fs.readdirSync('.').includes('out.txt'))\"",
  'node parent.js',
  // What one line sets is not there for the next (one realm runs both on no-COI).
  'node --stack-trace-limit=2 --title=svc --throw-deprecation -C development -p "[Error.stackTraceLimit, process.title, process.throwDeprecation, require(\'#db\')].join()"',
  "node -p \"[Error.stackTraceLimit, process.title === 'svc', process.throwDeprecation, require('#db')].join()\"",
];
