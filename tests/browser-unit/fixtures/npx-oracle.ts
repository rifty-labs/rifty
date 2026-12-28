import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractNpm } from './npm-express/oracle.ts';

export const cases = [
  'npx probe fail',
  'PATH=/custom:$PATH:/custom npx probe',
  'npx --no-install -- probe --flag',
  'npx @local/cli',
  "sh -c 'npx probe'",
  'npm run inner',
  'node shell.cjs',
  'cd sub && npx probe',
  'cd own && npx probe',
  'cd mono/ws/a/sub && npx probe',
];
export const files: Record<string, string> = {
  'package.json': JSON.stringify({
    name: 'root',
    version: '1.0.0',
    config: { region: 'here' },
    scripts: { inner: 'npx probe' },
  }),
  '.npmrc': 'ignore-scripts=true\n',
  'own/package.json': '{"name":"own","version":"2.0.0"}',
  'sub/keep': '',
  'mono/package.json': '{"name":"mono","workspaces":["ws/*"]}',
  'mono/ws/a/package.json': '{"name":"a"}',
  'mono/ws/a/sub/keep': '',
  'node_modules/@local/cli/package.json':
    '{"name":"@local/cli","version":"1.0.0","bin":{"probe":"probe.js"}}',
  'node_modules/.bin/probe': "#!/usr/bin/env node\nimport('../../probe.cjs');\n",
  'shell.cjs': `require('node:child_process').exec('npx probe', (err, out) => { if(err) throw err; process.stdout.write(out) })`,
  'probe.cjs': `const env = process.env;
const row = {cwd:process.cwd()};
for(const key of Object.keys(env)){
  if(/^(PATH$|npm_|INIT_CWD$|NODE$)/.test(key)) row[key]=env[key];
}
console.log(JSON.stringify(row));
if(process.argv[2]==='fail')process.exitCode=23;`,
};
export function measured(exit: number | null, out: string) {
  if (!out.includes('{"cwd"')) throw new Error(out);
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
        env: { PATH, HOME: dir },
        encoding: 'utf8',
        timeout: 30000,
      });
      if (run.error) throw run.error;
      const { exit, row } = measured(run.status, run.stdout);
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
        .replaceAll(process.execPath, '/usr/local/bin/rifty')
        .replaceAll(dirname(dirname(process.execPath)), '/usr/local')
        .replace(`${process.platform} ${process.arch} workspaces/`, 'rifty wasm32 workspaces/');
      return { exit, row: JSON.parse(json) };
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
