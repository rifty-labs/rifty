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
  'old.js': "require('util').deprecate(() => console.log('ran'), 'old call', 'DEP0998')();\n",
  'warn.js': `process.emitWarning('old call', 'DeprecationWarning', 'DEP0999');
console.log(process.noDeprecation, process.listenerCount('warning'));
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
};

export const COMMAND_LINES: readonly string[] = [
  'node --env-file=.env app.js one --two',
  'node --env-file .env --env-file=.env.local app.js',
  'NAME=shell node --env-file=.env --env-file-if-exists=.env.local app.js',
  'node --env-file=.env.nope app.js',
  'node --env-file=.env.preload app.js',
  'NODE_OPTIONS="--max-old-space-size=4096 --require ./instrument.js" node app.js',
  'NODE_OPTIONS=--bogus node app.js',
  'node -r ./instrument.js --max-old-space-size=4096 --no-warnings app.js',
  'node -C development db.js',
  'node db.js',
  'node --check app.js && echo compiles',
  'node --check broken.js',
  'node --check open.js',
  'node --no-deprecation warn.js',
  'node --no-deprecation old.js',
  'node --disable-warning=DEP0999 warn.js',
  'node --bogus app.js',
  './tool x',
  "node -p \"path.join(os.EOL.length + '', 'b')\"",
  "node -e \"fs.writeFileSync('out.txt', 'x'); console.log(fs.readdirSync('.').includes('out.txt'))\"",
  'node parent.js',
  // What one line sets is not there for the next (one realm runs both on no-COI).
  'node --stack-trace-limit=2 --title=svc --throw-deprecation -C development -p "[Error.stackTraceLimit, process.title, process.throwDeprecation, require(\'#db\')].join()"',
  "node -p \"[Error.stackTraceLimit, process.title === 'svc', process.throwDeprecation, require('#db')].join()\"",
];
