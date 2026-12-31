import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractNpm } from './npm-express/oracle.ts';

const settings = {
  'legacy-peer-deps': 'true',
  'strict-peer-deps': 'true',
  'auto-install-peers': 'true',
  'shamefully-hoist': 'true',
  registry: 'https://packages.test/',
  'save-exact': 'true',
  'engine-strict': 'true',
  'script-shell': '/bin/sh',
  'ignore-scripts': 'true',
  'unknown-setting': 'yes',
  loglevel: 'silent',
};
const env = Object.entries(settings)
  .map(([key, value]) => `npm_config_${key.replaceAll('-', '_')}=${value}`)
  .join(' ');
export const cases = [
  'PATH=/custom:$PATH:/custom npm run probe',
  'cd settings && npx probe',
  `${env} npx probe`,
  'cd broken && npx probe',
  'cd missing && npx probe',
  "env 'npm_config_//packages.test/:_authToken=${TOKEN}' npx probe",
  'cd invalid && npx probe',
  'cd invalid/sub && npx probe',
  'cd bad-array/sub && npx probe',
  'cd monorepo/packages/one/deep/src && npx probe',
  'cd monorepo/packages/excluded/src && npx probe',
  'cd monorepo/packages/except/src && npx probe',
  'cd monorepo/packages/tree/src && npx probe',
  'cd monorepo/unrelated/src && npx probe',
  'node link.cjs && cd node_modules/linked && npx probe',
  'npx probe fail',
  'PATH=/custom:$PATH:/custom npx probe',
  'npx --no-install -- probe --flag',
  'npx @local/cli',
  'npx options "a b"',
  'npx @local/options',
  'npx script "a b"',
  "sh -c 'npx probe'",
  'npm run inner',
  'node shell.cjs',
  'node shell.cjs options',
  'node direct.cjs',
  'node link-own.cjs && cd own-link && npx probe',
  'cd sub && npx probe',
  'cd own && npx probe',
  'cd bash && npx probe',
  'cd mono/ws/a/sub && npx probe',
];
export const files: Record<string, string> = {
  'package.json': JSON.stringify({
    name: 'root',
    version: '1.0.0',
    config: { region: 'here' },
    scripts: { inner: 'npx probe', probe: 'probe' },
  }),
  '.npmrc': 'ignore-scripts=true\n',
  'own/package.json': '{"name":"own","version":"2.0.0"}',
  'bash/package.json': '{"name":"bash","config":{"a-b":true}}',
  'bash/.npmrc': 'script-shell=/bin/bash\n',
  'sub/keep': '',
  'settings/package.json': '{"name":"settings"}',
  'settings/.npmrc': [
    ...Object.entries(settings).map(([k, v]) => `${k}=${v}`),
    '//packages.test/:_authToken=${TOKEN}',
  ].join('\n'),
  'broken/package.json': '{',
  'missing/node_modules/keep': '',
  'invalid/package.json': '{"name":"invalid","workspaces":"invalid"}',
  'invalid/sub/package.json': '{"name":"sub"}',
  'bad-array/package.json': '{"name":"bad","workspaces":[1]}',
  'bad-array/sub/package.json': '{"name":"sub"}',
  'monorepo/package.json': JSON.stringify({
    name: 'monorepo',
    workspaces: {
      packages: ['!packages/except', 'packages/**', '!packages/excluded', '!packages/tree/**'],
    },
  }),
  'monorepo/packages/one/package.json': '{"name":"one"}',
  'monorepo/packages/one/deep/package.json': '{"name":"deep"}',
  'monorepo/packages/one/deep/src/keep': '',
  'monorepo/packages/excluded/package.json': '{"name":"excluded"}',
  'monorepo/packages/excluded/src/keep': '',
  'monorepo/packages/except/package.json': '{"name":"except"}',
  'monorepo/packages/except/src/keep': '',
  'monorepo/packages/tree/package.json': '{"name":"tree"}',
  'monorepo/packages/tree/src/keep': '',
  'monorepo/unrelated/package.json': '{"name":"unrelated"}',
  'monorepo/unrelated/src/keep': '',
  'link.cjs': "require('node:fs').symlinkSync('../monorepo/packages/one','node_modules/linked')",

  'mono/package.json': '{"name":"mono","workspaces":["ws/*"]}',
  'mono/ws/a/package.json': '{"name":"a"}',
  'mono/ws/a/sub/keep': '',
  'node_modules/@local/cli/package.json':
    '{"name":"@local/cli","version":"1.0.0","bin":{"probe":"probe.js"}}',
  // Node options on the `#!` line, and a program of sh.
  'node_modules/@local/options/package.json':
    '{"name":"@local/options","version":"1.0.0","bin":{"options":"cli.js"}}',
  'node_modules/.bin/options':
    "#!/usr/bin/env -S node --no-warnings --require ./setup.cjs --import ./setup.mjs\nimport('../../probe.cjs');\n",
  'node_modules/.bin/script': '#!/bin/sh\nnode probe.cjs "$0" "$@"\n',
  'setup.cjs': "globalThis.setup = ['require'];",
  'setup.mjs': "globalThis.setup.push('import');",
  'node_modules/.bin/probe': "#!/usr/bin/env node\nimport('../../probe.cjs');\n",
  'shell.cjs': `require('node:child_process').exec('npx ' + (process.argv[2] ?? 'probe'), (err, out) => { if(err) throw err; process.stdout.write(out) })`,
  'direct.cjs': `require('node:child_process').execFile('npx', ['probe'], { cwd: 'own' }, (err, out) => { if(err) throw err; process.stdout.write(out) })`,
  'link-own.cjs': "require('node:fs').symlinkSync('own','own-link')",
  'probe.cjs': `const env = process.env;
const row = {cwd:process.cwd(),args:process.argv.slice(2).join('|'),execArgv:process.execArgv.join(' '),setup:String(globalThis.setup)};
for(const key of Object.keys(env)){
  if(/^(PATH$|PWD$|npm_|INIT_CWD$|NODE$)/.test(key)) row[key]=env[key];
}
console.log(JSON.stringify(row));
// Without COI the next command has the same globals.
delete globalThis.setup;
if(process.argv[2]==='fail')process.exitCode=23;`,
};
export function measured(exit: number | null, out: string) {
  if (!out.includes('{"cwd"'))
    return { exit, row: { error: out.replaceAll('\r\n', '\n') } as Record<string, string> };
  const row = JSON.parse(out.slice(out.indexOf('{"cwd"'), out.lastIndexOf('}') + 1)) as Record<
    string,
    string
  >;
  return { exit, row };
}
export function oracle(root: string) {
  const dir = mkdtempSync(join(tmpdir(), 'npx-env-'));
  try {
    extractNpm(dir);
    const app = join(dir, 'app');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    for (const name of ['npm', 'npx'])
      symlinkSync(join(dir, 'package/bin', `${name}-cli.js`), join(bin, name));
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), body, { mode: 0o755 });
    }
    const PATH = `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`;
    return cases.map((line) => {
      const run = spawnSync('/bin/sh', ['-c', line], {
        cwd: app,
        env: { PATH, HOME: dir, PWD: app },
        encoding: 'utf8',
        timeout: 30000,
      });
      if (run.error) throw run.error;
      const { exit, row } = measured(run.status, run.stdout + run.stderr);
      if (row.error) {
        if (!row.error.startsWith('Exit prior to config file resolving'))
          throw new Error(row.error);
        return { exit, row };
      }
      const ancestors = [];
      for (let d = dir; d !== '/'; d = dirname(d)) ancestors.push(`${d}/node_modules/.bin:`);
      row.PATH = row.PATH.replaceAll(ancestors.join(''), '').replace(
        PATH,
        '/usr/local/bin:/usr/bin:/bin',
      );
      const json = JSON.stringify(row)
        .replaceAll(app, root)
        .replaceAll(`${dir}/package`, '/usr/local/lib/node_modules/npm')
        .replaceAll(dir, '/home/rifty')
        .replaceAll(dirname(dirname(process.execPath)), '/usr/local')
        .replace(`${process.platform} ${process.arch} workspaces/`, 'rifty wasm32 workspaces/');
      return { exit, row: JSON.parse(json) };
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
