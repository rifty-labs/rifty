/** Install scripts of a project and its packages, for real npm and for rifty's. */
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { expect } from '@playwright/test';
import { withNpm } from './scenario.ts';

/** Tells `scripts.log` which script runs where; with `env`, what npm tells it. */
const LOG = `const fs = require('node:fs');
const env = process.env;
const root = env.npm_config_local_prefix;
const places = [
  [env.npm_execpath.replace('/bin/npm-cli.js', ''), '<npm>'], [root, '<app>'], [process.execPath, '<node>'],
  [env.npm_config_global_prefix, '<prefix>'], [env.HOME, '<home>'],
];
const plain = (text) => places.reduce((so, [path, name]) => so.replaceAll(path, name), text);
const lines = [plain(process.cwd()) + ' ' + env.npm_lifecycle_event];
if (process.argv[2] === 'env')
  for (const name of Object.keys(env).sort()) {
    if (!/^(?:npm_|INIT_CWD|PATH$|NODE|COLOR$|EDITOR$|HOME$)/.test(name)) continue;
    let value = plain(env[name]);
    if (name === 'PATH') {
      const path = value.split(':');
      value = path.slice(0, path.findIndex((dir) => dir.endsWith('/node-gyp-bin')) + 1).filter((dir) => /^<(?:app|npm)>/.test(dir)).join(':');
    }
    if (name === 'npm_config_registry') continue;
    if (name === 'npm_package_resolved') value = value.replace(/^https?:\\/\\/[^/]+/, '');
    if (name === 'npm_config_user_agent') value = value.replace(/node\\/v[\\d.]+ \\S+ \\S+/, '<node>');
    lines.push('  ' + name + '=' + value);
  }
fs.appendFileSync(root + '/scripts.log', lines.join('\\n') + '\\n');
`;

const BIN = `#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.npm_config_local_prefix + '/scripts.log', 'ran ' + require('./package.json').name + "'s command\\n");
`;

/** As esbuild's: installs what it needs in a directory of its own, and takes a file of it. */
const FETCH = `const cp = require('node:child_process');
const fs = require('node:fs');
fs.mkdirSync('npm-install');
fs.writeFileSync('npm-install/package.json', '{}');
const line = 'npm install --loglevel=error --prefer-offline --no-audit --progress=false second@1.0.0';
cp.exec(line, { cwd: 'npm-install', env: { ...process.env, npm_config_global: undefined } }, (error) => {
  if (error) throw error;
  if (process.argv[2]) process.exit(4);
  fs.renameSync('npm-install/node_modules/second/package.json', 'fetched.json');
  fs.rmSync('npm-install', { recursive: true });
});
`;

/** Ends by a signal no program can catch. */
const KILL = 'node -p "process.kill(process.pid, \'SIGKILL\')"';

/** Tells the project that it runs. */
const WAIT = `require('node:fs').writeFileSync(process.env.npm_config_local_prefix + '/up.txt', '');
setInterval(() => {}, 1e3);
`;

interface Package {
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly files?: Readonly<Record<string, string>>;
}

/** By name; one of several versions: `name@version`. */
const PACKAGES: Readonly<Record<string, Package>> = {
  first: {
    manifest: {
      dependencies: { second: '1.0.0' },
      engines: { node: '>=1' },
      bin: { first_tool: './bin.js' },
      scripts: {
        preinstall: 'node log.cjs env',
        install: 'first_tool 2>/dev/null && second 2>&1',
        prepare: 'exit 1',
      },
    },
  },
  second: { manifest: { bin: './bin.js', scripts: { postinstall: 'node log.cjs env' } } },
  fails: {
    manifest: {
      bin: './bin.js',
      dependencies: { second: '1.0.0' },
      scripts: { install: 'echo says; node fails.cjs', postinstall: 'node log.cjs' },
    },
    files: { 'fails.cjs': "console.error('complains'); process.exit(5);" },
  },
  missing: { manifest: { scripts: { postinstall: 'no-such-command --x' } } },
  killed: { manifest: { scripts: { postinstall: KILL } } },
  maybe: {
    manifest: {
      bin: './bin.js',
      dependencies: { needed: '1.0.0' },
      scripts: { install: 'exit 1' },
    },
  },
  needed: { manifest: { bin: './bin.js' } },
  fetches: {
    manifest: { scripts: { postinstall: 'node fetch.cjs' } },
    files: { 'fetch.cjs': FETCH },
  },
  leaves: {
    manifest: { scripts: { postinstall: 'node fetch.cjs and-fail' } },
    files: { 'fetch.cjs': FETCH },
  },
  patches: {
    manifest: {
      dependencies: { needed: '1.0.0' },
      scripts: { postinstall: 'node log.cjs && echo patched > ../needed/note.txt' },
    },
  },
  edits: {
    manifest: { scripts: { postinstall: 'node edit.cjs' } },
    files: {
      'edit.cjs': `const fs = require('node:fs');
const path = process.env.npm_config_local_prefix + '/package.json';
fs.writeFileSync(path, JSON.stringify({ ...JSON.parse(fs.readFileSync(path)), config: { by: 'edits' } }));
`,
    },
  },
  'edits-fails': {
    manifest: { scripts: { postinstall: 'node ../edits/edit.cjs; exit 4' } },
  },
  // Whose descendant a script is: of the npm its program started.
  below: {
    manifest: { scripts: { postinstall: 'node below.cjs > note.txt' } },
    files: {
      'below.cjs': `const rows = require('node:child_process').execSync('ps -A -o ppid,pid', { encoding: 'utf8' });
const parents = new Map(rows.trim().split('\\n').slice(1).map((row) => row.trim().split(/ +/).reverse()));
const npm = require('node:fs').readFileSync(process.env.npm_config_local_prefix + '/npm.pid', 'utf8');
let pid = String(process.pid);
while (pid && pid !== npm) pid = parents.get(pid);
console.log(pid ? 'below its npm' : 'not below it');
`,
    },
  },
  // Tells what it hears, and ends by itself; `after` is npm's next script.
  hears: {
    manifest: {
      dependencies: { needed: '1.0.0' },
      scripts: { install: 'node hears.cjs', postinstall: 'echo after >> ../../heard' },
    },
    files: {
      'hears.cjs': `const say = (text) => require('node:fs').appendFileSync('../../heard', text + '\\n');
process.on('SIGINT', () => say('INT'));
process.on('SIGTERM', () => { say('TERM'); process.exit(0); });
say('ready');
setTimeout(() => { say('own end'); process.exit(0); }, 1500);
`,
    },
  },
  dozes: { manifest: { scripts: { postinstall: 'echo ready > ../../heard; sleep 30' } } },
  // The shell's own command runs when the signal comes.
  naps: {
    manifest: {
      scripts: { postinstall: 'echo ready > ../../heard; sleep 1; echo slept >> ../../heard' },
    },
  },
  // Lives with the failure of an npm of its own; `inside` is the package that one installs.
  hosts: {
    manifest: {
      scripts: {
        postinstall:
          'mkdir own && cd own && echo {} > package.json && npm install inside; echo inner $? >> ../../../heard',
      },
    },
  },
  inside: { manifest: { scripts: { install: 'echo ready > ../../../../../heard; sleep 1' } } },
  stays: {
    manifest: { scripts: { postinstall: 'node stays.cjs 2>../../errors' } },
    files: {
      'stays.cjs':
        "require('node:fs').writeFileSync('../../started', ''); setTimeout(() => {}, 3000);",
    },
  },
  sets: { manifest: { scripts: { postinstall: 'echo ignore-scripts=true > ../../.npmrc' } } },
  'tool@1.0.0': { manifest: { bin: './bin.js' } },
  'tool@2.0.0': {
    manifest: { bin: './bin.js', scripts: { preinstall: 'test ! -e ../.bin/tool' } },
  },
  // Leaves a project installed in itself.
  'nests@1.0.0': {
    manifest: {
      scripts: {
        postinstall:
          "mkdir own && cd own && echo '{}' > package.json && npm install needed@1.0.0 >/dev/null 2>&1 && echo one > ../note.txt",
      },
    },
  },
  // They run until a key: two programs, and the shell's own command.
  dies: { manifest: { scripts: { postinstall: 'node dies.cjs' } }, files: { 'dies.cjs': WAIT } },
  listens: {
    manifest: { scripts: { postinstall: 'node listens.cjs' } },
    files: {
      'listens.cjs': `process.on('SIGINT', () => { console.log('bye'); process.exit(0); });\n${WAIT}`,
    },
  },
  // The same by `exec`: npm sees the program's own end.
  'exec-zero': {
    manifest: { scripts: { postinstall: 'exec node listens.cjs' } },
    files: {
      'listens.cjs': `process.on('SIGINT', () => { console.log('bye'); process.exit(0); });\n${WAIT}`,
    },
  },
  'exec-four': {
    manifest: { scripts: { postinstall: 'exec node listens.cjs' } },
    files: {
      'listens.cjs': `process.on('SIGINT', () => { console.log('bye'); process.exit(4); });\n${WAIT}`,
    },
  },
  sleeps: {
    manifest: {
      scripts: { postinstall: 'echo > "$npm_config_local_prefix/up.txt"; sleep 60; echo no' },
    },
  },
  'nests@2.0.0': { manifest: { scripts: { postinstall: 'test ! -e own && echo two > note.txt' } } },
};

const BLOCK = 512;
/** One ustar entry. */
function entry(name: string, text: string): Buffer {
  const data = Buffer.from(text);
  const head = Buffer.alloc(BLOCK);
  const field = (value: string, at: number) => head.write(value, at, 'latin1');
  field(`package/${name}`, 0);
  field('0000755\0', 100);
  field('0000000\0', 108);
  field('0000000\0', 116);
  field(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  field('00000000000\0', 136);
  field('0', 156);
  field('ustar\x0000', 257);
  head.fill(' ', 148, 156);
  const sum = head.reduce((total, byte) => total + byte, 0);
  field(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([head, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);
}

const published = Object.entries(PACKAGES).map(([key, { manifest, files }]) => {
  const [name, number = '1.0.0'] = key.split('@') as [string, string?];
  const full = { name, version: number, ...manifest };
  const all = { 'package.json': JSON.stringify(full), 'log.cjs': LOG, 'bin.js': BIN, ...files };
  const entries = Object.entries(all).map(([path, text]) => entry(path, text));
  const tarball = gzipSync(Buffer.concat([...entries, Buffer.alloc(2 * BLOCK)]));
  const path = `/${name}/-/${name}-${number}.tgz`;
  const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
  const version = { ...full, dist: { tarball: `https://registry.npmjs.org${path}`, integrity } };
  return { name, number, path, tarball, version };
});

export function answer(path: string): { status: number; json?: unknown; body?: Buffer } {
  const file = published.find(({ path: at }) => at === path);
  if (file) return { status: 200, body: file.tarball };
  const all = published.filter(({ name }) => path === `/${name}`);
  if (all.length === 0) return { status: 404, json: { error: 'Not found' } };
  const versions = Object.fromEntries(all.map(({ number, version }) => [number, version]));
  const latest = all.at(-1)!.number;
  return { status: 200, json: { name: all[0]!.name, 'dist-tags': { latest }, versions } };
}

const own = 'node log.cjs';
/** `npmrc`, `manifest`: the project's; `lines`: npm's commands in it, one after another. */
const CASES = {
  order: {
    manifest: {
      config: { port: 80, nested: { deep: true } },
      dependencies: { first: '1.0.0' },
      scripts: {
        preinstall: own,
        install: own,
        postinstall: `${own} env`,
        prepublish: own,
        preprepare: own,
        prepare: 'second &&\necho "prepared $npm_package_name"',
        postprepare: own,
      },
    },
    lines: [
      ...['install', 'install', 'install needed', 'uninstall first', 'install first'],
      'install --ignore-scripts',
    ],
  },
  bad: {
    manifest: { dependencies: { needed: '1.0.0' }, scripts: { prepare: own } },
    lines: [
      ...['install', 'install fails', 'install missing', 'install killed', 'install leaves'],
      'install',
    ],
  },
  first: {
    manifest: { dependencies: { fails: '1.0.0' }, scripts: { prepare: own } },
    lines: ['install'],
  },
  optional: {
    manifest: {
      dependencies: { second: '1.0.0' },
      optionalDependencies: { maybe: '1.0.0', leaves: '1.0.0' },
    },
    lines: ['install', 'install'],
  },
  own: {
    manifest: {
      dependencies: { needed: '1.0.0' },
      scripts: { prepare: 'echo says; exit 7', postprepare: own },
    },
    lines: ['install'],
  },
  'own-killed': {
    manifest: { dependencies: { needed: '1.0.0' }, scripts: { prepare: KILL } },
    lines: ['install'],
  },
  setting: {
    npmrc: 'ignore-scripts=true\n',
    manifest: { dependencies: { first: '1.0.0' }, scripts: { prepare: own } },
    lines: ['install', 'install', 'uninstall first', 'install first --ignore-scripts=false'],
  },
  // As with patch-package: `install second` does not run the project's script, its patch stays.
  patches: {
    manifest: {
      dependencies: { patches: '1.0.0' },
      scripts: { postinstall: 'echo by the project >> node_modules/needed/note.txt' },
    },
    lines: ['install', 'install', 'install second'],
  },
  edits: {
    manifest: { scripts: { prepare: own } },
    lines: ['install edits', 'install', 'install edits-fails'],
  },
  below: { manifest: { dependencies: { below: '1.0.0' } }, lines: ['install'] },
  sets: {
    manifest: { dependencies: { sets: '1.0.0' }, scripts: { prepare: own } },
    lines: ['install', 'install'],
  },
  tool: { manifest: { dependencies: { tool: '1.0.0' } }, lines: ['install', 'install tool@2.0.0'] },
  nests: {
    manifest: { dependencies: { nests: '1.0.0' } },
    lines: ['install', 'install nests@2.0.0', 'install nests@1.0.0', 'uninstall nests'],
  },
  policy: {
    manifest: {
      dependencies: { first: '1.0.0', fetches: '1.0.0' },
      allowScripts: { second: false, 'first@1.0.0 || 2.0.0': true, 'fetches@^1.0.0': true },
    },
    lines: ['install'],
  },
} as const;
export type Case = keyof typeof CASES;

/**
 * `node case.cjs run <case>`: its commands, each with what its caller got and what it left;
 * `make <dir> <case>` and `state <dir>` for the commands of a terminal between them.
 */
const CASE = `const cp = require('node:child_process');
const fs = require('node:fs');
const cases = require('./cases.json');
const [step, dir, name = dir] = process.argv.slice(2);
const make = () => {
  fs.mkdirSync(dir);
  const { npmrc, manifest } = cases[name];
  fs.writeFileSync(dir + '/package.json', JSON.stringify({ name: 'app', version: '2.0.0', ...manifest }));
  fs.writeFileSync(dir + '/log.cjs', fs.readFileSync('log.cjs'));
  if (npmrc) fs.writeFileSync(dir + '/.npmrc', npmrc);
};
const list = (path) => { try { return fs.readdirSync(path).sort(); } catch { return null; } };
// npm leaves the commands of a package it has put back out: they lead nowhere.
const commands = (dir) => list(dir)?.filter((name) => fs.existsSync(dir + '/' + name));
const json = (path) => { try { return JSON.parse(fs.readFileSync(path, 'utf8')); } catch { return null; } };
const state = () => {
  let log = '';
  try { log = fs.readFileSync(dir + '/scripts.log', 'utf8'); fs.rmSync(dir + '/scripts.log'); } catch {}
  return {
    log: log.split('\\n').filter(Boolean),
    tree: list(dir + '/node_modules')?.filter((name) => name !== '.rifty-install-stamp.json'),
    commands: commands(dir + '/node_modules/.bin'),
    fetched: list(dir + '/node_modules/fetches'),
    notes: list(dir + '/node_modules')?.flatMap((name) => {
      const path = dir + '/node_modules/' + name + '/note.txt';
      return fs.existsSync(path) ? [name + ': ' + fs.readFileSync(path, 'utf8')] : [];
    }),
    manifest: ['dependencies', 'config'].map((field) => json(dir + '/package.json')?.[field]),
    lock: Object.entries(json(dir + '/package-lock.json')?.packages ?? {}).map(
      ([at, { hasInstallScript, optional }]) => [at, !!hasInstallScript, !!optional]),
  };
};
const here = fs.realpathSync('.');
/**
 * Without the two npms' own words on an install and on their logs, and no "Killed" of dash's:
 * rifty's sh is silent (docs/backlog/shell/sh-executor-dash-differences.md).
 */
const said = (text) => text.replaceAll(here, '<here>')
  .split('\\n').filter((line) =>
  line.trim() && !/^(?:(?:npm error )?Killed$|npm: (?:WARNING: package.json changed|installing|installed|removing|removed|\\+|no dep)|added |up to date|changed |removed |found |npm error A complete log|npm error .*_logs)/.test(line));
(async () => {
  if (step === 'make') return make();
  if (step === 'state') return console.log('state ' + JSON.stringify(state()));
  make();
  const steps = [];
  for (const line of cases[name].lines) {
    const got = await new Promise((resolve) => {
      const npm = cp.exec('npm ' + line, { cwd: dir }, (error, stdout, stderr) =>
        resolve({ code: error ? (error.code ?? error.signal) : 0, stdout: said(stdout), stderr: said(stderr) }));
      fs.writeFileSync(dir + '/npm.pid', String(npm.pid));
    });
    steps.push({ line, ...got, ...state() });
  }
  console.log('state ' + JSON.stringify(steps));
})();
`;

/** Kills npm while a package's script runs: what the script's own `2>` holds a second later. */
const KILL_NPM = `const cp = require('node:child_process');
const fs = require('node:fs');
fs.mkdirSync('killed');
process.chdir('killed');
fs.writeFileSync('package.json', '{}');
const npm = cp.spawn(process.execPath, [process.env.NPM_CLI ?? '/usr/local/lib/node_modules/npm/bin/npm-cli.js', 'install', 'stays'], { stdio: 'ignore' });
const look = setInterval(() => {
  if (!fs.existsSync('started')) return;
  clearInterval(look);
  npm.kill('SIGKILL');
}, 20);
npm.on('exit', (code, by) => setTimeout(() =>
  console.log('state ' + JSON.stringify({ code, by, errors: fs.readFileSync('errors', 'utf8') })), 1000));
`;

/** `node signal-npm.cjs npm|group <package> <signal…>`: while the package's script runs. */
const SIGNAL_NPM = `const cp = require('node:child_process');
const fs = require('node:fs');
const [to, name, ...signals] = process.argv.slice(2);
const dir = ['signal', to, name, ...signals].join('-');
fs.mkdirSync(dir);
process.chdir(dir);
fs.writeFileSync('package.json', '{"name":"signalled","version":"1.0.0"}');
const npm = cp.spawn(process.execPath, [process.env.NPM_CLI ?? '/usr/local/lib/node_modules/npm/bin/npm-cli.js', 'install', name], { detached: to === 'group' });
let stderr = '';
npm.stderr.on('data', (text) => (stderr += text));
const look = setInterval(() => {
  if (!fs.existsSync('heard')) return;
  clearInterval(look);
  signals.forEach((signal, i) => setTimeout(() => (to === 'group' ? process.kill(-npm.pid, signal) : npm.kill(signal)), i * 300));
}, 20);
npm.on('close', (code, by) => console.log('state ' + JSON.stringify({
  code, by, heard: fs.readFileSync('heard', 'utf8'), files: fs.readdirSync('.').sort(),
  manifest: fs.readFileSync('package.json', 'utf8'), said: stderr.split('\\n').filter((line) => /error (?:process|path|command|signal)/.test(line)).map((line) => line.replaceAll(process.cwd(), '<here>')),
  tree: fs.existsSync('node_modules') ? fs.readdirSync('node_modules').filter((name) => !name.startsWith('.')) : null,
})));
`;

export const FILES = {
  'signal-npm.cjs': SIGNAL_NPM,
  'package.json': '{"name":"around","version":"1.0.0"}',
  'cases.json': JSON.stringify(CASES),
  'case.cjs': CASE,
  'kill-npm.cjs': KILL_NPM,
  'log.cjs': LOG,
};

export const linesOf = (name: Case): readonly string[] => CASES[name].lines;

/** One npm command of a case. */
interface Step {
  readonly line: string;
  readonly code: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

/** What a `case.cjs` printed. */
export const stateIn = (out: string) =>
  JSON.parse(/^state (.*)$/m.exec(out)?.[1] ?? JSON.stringify(`no state: ${out}`));

/** A step typed in the terminal of the project at `root` leaves and prints what `native` did. */
export function expectTyped(
  typed: { readonly exit?: number; readonly out: string; readonly state: unknown },
  native: Step,
  root: string,
): void {
  const { line, code, stdout, stderr, ...state } = native;
  expect(typed.exit, typed.out).toBe(code);
  for (const text of [...stdout, ...stderr])
    expect(typed.out, line).toContain(text.replaceAll('<here>', root));
  expect(typed.state, line).toEqual(state);
}

/** What each prints on Node 24.16.0 with npm 11.21.3. */
export const linesOnNode = (lines: readonly string[]) =>
  withNpm(FILES, answer, (node) =>
    Promise.all(lines.map(async (line) => stateIn((await node(line.split(' '))).stdout))),
  );

export const onNode = (names: readonly Case[]): Promise<Step[][]> =>
  linesOnNode(names.map((name) => `case.cjs run ${name}`));
