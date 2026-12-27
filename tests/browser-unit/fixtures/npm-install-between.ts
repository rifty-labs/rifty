import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { extractNpm } from './npm-express/oracle.ts';

/** `dep` is asked for before it is installed, then after: by the next program, and by the one that installed it. */
const ask = `const ask = () => { try { return require('dep'); } catch (e) { return e.code; } };`;
const one = `${ask}
const before = ask();
require('node:child_process').exec('npm install ./dep-1.0.0.tgz', (error) => console.log('one:', before, error ? 'failed' : 'installed', ask()));
`;
export const files = {
  'package.json': JSON.stringify({
    name: 'app',
    private: true,
    scripts: { again: 'node a.js && npm install ./dep-2.0.0.tgz && node a.js' },
  }),
  '.npmrc': 'offline=true\naudit=false\nfund=false\nupdate-notifier=false\nprogress=false\n',
  'a.js': `${ask}\nconsole.log('a:', ask());\n`,
  // A server asks as `a.js` does; restarted after every `node a.js`, it answers the same.
  'serve.js': `${ask}
console.log('a:', ask());
require('node:http').createServer().listen(3614, () => console.log('listening'));
`,
  'one.js': one,
  'v1/package.json': '{"name":"dep","version":"1.0.0","main":"lib.js"}',
  'v1/lib.js': "module.exports = 'v1';\n",
  'v2/package.json': '{"name":"dep","version":"2.0.0","exports":"./main.js"}',
  'v2/main.js': "module.exports = 'v2';\n",
};
export const commands = [
  'npm pack ./v1 ./v2',
  'node a.js',
  'node one.js', // No node_modules yet: found.
  'node a.js',
  'npm run again',
  'npm uninstall dep',
  'node a.js',
];

/** The programs' own lines. */
export const said = (output: string): string[] =>
  output
    .replaceAll('\r', '')
    .split('\n')
    .filter((line) => /^(?:a|one): /.test(line));

/** Node 24.16.0 and npm 11.21.3. */
export function installBetweenOracle(): { exit: number | null; said: string[] }[] {
  const dir = mkdtempSync(join(tmpdir(), 'npm-install-between-'));
  try {
    extractNpm(dir);
    const cwd = join(dir, 'app');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), text);
    }
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'npm'),
      `#!/bin/sh\nexec "${process.execPath}" "${join(dir, 'package/bin/npm-cli.js')}" "$@"\n`,
      { mode: 0o755 },
    );
    return commands.map((line) => {
      const ran = spawnSync('/bin/sh', ['-c', line], {
        cwd,
        env: { HOME: dir, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin` },
        encoding: 'utf8',
        timeout: 30_000,
      });
      return { exit: ran.status, said: said(ran.stdout + ran.stderr) };
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
