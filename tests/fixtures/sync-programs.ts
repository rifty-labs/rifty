/** What packages do with the synchronous forms of `child_process`. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const SYNC_FILES: Record<string, string> = {
  'sub/note.txt': 'in sub\n',
  'fail.cjs': `process.stdout.write('out'); process.stderr.write('why'); process.exitCode = 5;`,
  // The same program again, one process deeper: its own parent then answers its calls.
  'nested.cjs': `
require('node:child_process')
  .spawn(process.execPath, [process.argv[2]], { stdio: 'inherit' })
  .on('close', (code) => { process.exitCode = code; });`,
  'options.cjs': `
const { execSync, execFileSync, spawnSync } = require('node:child_process');
const show = (name, value) => console.log(name, JSON.stringify(value));
const failure = (run) => {
  try { return run(); } catch (e) {
    return [e.message, e.status, e.signal, String(e.stdout), String(e.stderr)];
  }
};
show('encoding', execSync('echo hi', { encoding: 'utf8' }));
show('bytes', [...execSync('echo hi')]);
show('input', execSync('cat', { input: 'typed', encoding: 'utf8' }));
show('cwd', execSync('cat note.txt', { cwd: 'sub', encoding: 'utf8' }));
show('env', execSync('echo $WHO', { env: { ...process.env, WHO: 'me' }, encoding: 'utf8' }));
show('shell', spawnSync('echo a && echo b', { shell: true, encoding: 'utf8' }).stdout);
show('ignore', execSync('echo hi', { stdio: 'ignore' }));
show('exec-code', failure(() => execSync('node fail.cjs', { stdio: 'pipe' })));
show('file-code', failure(() => execFileSync('node', ['fail.cjs'], { stdio: 'pipe' })));
show('missing', spawnSync('no-such-program', ['x']).error.code);
// jest's resolver: a child on this terminal runs a command of its own and reads why it failed.
show('two-levels', failure(() => execFileSync('node', ['outer.cjs'], { stdio: 'inherit' })));`,
  // A thread blocks on its own ring; its process answers.
  'thread.cjs': `
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const { execSync, execFileSync, spawnSync } = require('node:child_process');
const utf8 = { encoding: 'utf8' };
const calls = {
  sh: () => execSync('echo hi', utf8),
  node: () => execSync('node -p 1+1', utf8),
  code: () => { const r = spawnSync('node', ['fail.cjs'], utf8); return [r.status, r.stdout, r.stderr]; },
  input: () => execFileSync('cat', { input: 'abc', ...utf8 }),
  file: () => {
    execFileSync('node', ['-e', "require('fs').writeFileSync('made.txt', 'x')"]);
    return require('node:fs').readFileSync('made.txt', 'utf8');
  },
};
if (isMainThread) {
  new Worker(__filename)
    .on('message', (line) => console.log(line))
    .on('error', (error) => console.log('error', error.message))
    .on('exit', (code) => console.log('exit ' + code));
} else {
  for (const [name, call] of Object.entries(calls)) {
    let said;
    try { said = JSON.stringify(call()); } catch (e) { said = 'THROW ' + e.message; }
    parentPort.postMessage(name + ' ' + said);
  }
}`,
  // The process loads child_process while its thread waits for a child it answers.
  'late-require.cjs': `
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const fs = require('node:fs');
if (isMainThread) {
  const poll = setInterval(() => {
    if (!fs.existsSync('ready')) return;
    clearInterval(poll);
    require('node:child_process');
    fs.writeFileSync('go', '');
  }, 20);
  new Worker(__filename).on('message', (line) => console.log(line));
} else {
  let said;
  try {
    const { status, stdout } = require('node:child_process').spawnSync('node', ['writer.cjs']);
    said = status + ' ' + stdout.length;
  } catch (e) { said = 'THROW ' + e.message; }
  parentPort.postMessage(said);
}`,
  // A Web Lock lives as long as its Worker: Node ends the child with the call.
  'locked.cjs': `
const { Worker, isMainThread } = require('node:worker_threads');
if (process.argv[2] === 'leaf') {
  const hold = setInterval(() => {}, 1000);
  navigator.locks.request('sync-child', () => {
    console.log('locked');
    clearInterval(hold);
    return new Promise(() => {});
  });
} else if (isMainThread && process.argv[2] === 'thread') {
  new Worker(__filename);
} else {
  const child = require('node:child_process').spawnSync('node', [__filename, 'leaf']);
  setTimeout(async () => {
    const { held } = await navigator.locks.query();
    console.log(child.stdout + ' ' + child.status + ' ' + held.some(({ name }) => name === 'sync-child'));
  }, 250);
}`,
  'writer.cjs': `
const fs = require('node:fs');
fs.writeFileSync('ready', '');
const poll = setInterval(() => {
  if (!fs.existsSync('go')) return;
  clearInterval(poll);
  process.stdout.write('a'.repeat(400000));
}, 20);`,
  'outer.cjs': `
try {
  require('node:child_process').execSync('node fail.cjs', { stdio: 'pipe', env: process.env });
} catch (e) {
  console.log('outer', JSON.stringify([e.status, String(e.stdout), String(e.stderr)]));
  process.exitCode = e.status;
}`,
  'release.cjs': `
const { execSync, execFileSync, spawnSync } = require('node:child_process');
const shell = require('shelljs');
const show = (name, value) => console.log(name, JSON.stringify(value));
Object.assign(process.env, {
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' });
process.chdir('work');
execSync('git init', { stdio: 'ignore' });
show('ignored', execSync('git add a.txt', { stdio: 'ignore' }));
execSync('git commit -m "first one"', { stdio: 'ignore' });
const head = execSync('git rev-parse HEAD', { encoding: 'utf8' });
show('head', /^[0-9a-f]{40}\\n$/.test(head));
show('short', execSync('git rev-parse --short HEAD').toString().trim() === head.slice(0, 7));
show('log', execFileSync('git', ['log', '--format=%s'], { encoding: 'utf8' }));
const nope = spawnSync('git', ['rev-parse', '--verify', 'nope'], { encoding: 'utf8' });
show('nope', [nope.status, nope.stdout, nope.stderr]);
// husky's bin link runs spawnSync('git', ['config', 'core.hooksPath', ...]).
show('husky', execSync('../node_modules/.bin/husky', { encoding: 'utf8' }));
show('hooks', execSync('git config core.hooksPath', { encoding: 'utf8' }));
// shelljs runs a node child synchronously, and that child runs the line.
const asked = shell.exec('git rev-parse HEAD', { silent: true });
show('shelljs', [asked.code, asked.stdout === head]);
const failed = shell.exec('node ../fail.cjs', { silent: true });
show('shelljs-code', [failed.code, failed.stdout, failed.stderr]);`,
  // What create-react-app, next, nx and jest's resolver ask of npm.
  'npm.cjs': `
const { execSync, execFileSync, spawnSync } = require('node:child_process');
const show = (name, value) => console.log(name, JSON.stringify(value));
const utf8 = { encoding: 'utf8' };
show('version', [spawnSync('npm', ['--version'], utf8).stdout, execSync('npm --version', utf8)]);
show('config', execSync('npm config get fund', utf8));
show('pkg', execFileSync('npm', ['pkg', 'get', 'name'], utf8));
show('run', spawnSync('npm', ['run', '--silent', 'three']).status);
try { execSync('npm run nope', { stdio: 'pipe' }); }
catch (e) { show('failed', [e.status, String(e.stderr).split('\\n')[0]]); }`,
  'work/a.txt': 'a\n',
  'ask.cjs': `
process.stdout.write('name? ');
process.stdin.once('data', (line) => { console.log('hello ' + String(line).trim()); process.exit(3); });`,
  'asking.cjs': `
const { execSync } = require('node:child_process');
try { execSync('echo ready && node ask.cjs', { stdio: 'inherit' }); }
catch (e) { console.log('status ' + e.status + ' ' + e.stdout); }`,
  'hold.cjs': `console.log('holding'); setInterval(() => {}, 60_000);`,
  'holding.cjs': `
try { require('node:child_process').execSync('node hold.cjs', { stdio: 'inherit' }); }
finally { console.log('resumed'); }`,
};

/** Live Node over the same files. */
export function nodeSyncOutput(entry: string, prepare?: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-sync-'));
  try {
    for (const [path, text] of Object.entries(SYNC_FILES)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    prepare?.(dir);
    return execFileSync(process.execPath, [entry], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `release.cjs` under Node 24.16.0 with git 2.53.0, husky 9.1.7, shelljs 0.10.0 (2026-12-23). */
export const RELEASE_OUTPUT = String.raw`ignored null
head true
short true
log "first one\n"
nope [128,"","fatal: Needed a single revision\n"]
husky ""
hooks ".husky/_\n"
shelljs [0,true]
shelljs-code [5,"out","why"]
`;

/** `npm.cjs` under Node 24.16.0 with npm 11.21.3, the image's (2026-12-23). */
export const NPM_OUTPUT = String.raw`version ["11.21.3\n","11.21.3\n"]
config "true\n"
pkg "\"bu-child-sync\"\n"
run 3
failed [1,"npm error Missing script: \"nope\""]
`;
