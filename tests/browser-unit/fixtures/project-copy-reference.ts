/**
 * Prints `project-copy.reference.txt`: each copy cell under Node with GNU coreutils over a project of the
 * same shape (the record a plain file, an "installed" target holding one of its own). Run where `node`
 * is v24.16.0 and `cp` GNU coreutils 9.4 (CI's ubuntu-24.04):
 * `node --experimental-strip-types tests/browser-unit/fixtures/project-copy-reference.ts`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PROGRAM, cellLine, cells } from './project-copy.ts';

const node = execFileSync('node', ['--version'], { encoding: 'utf8' }).trim();
const cp = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0] ?? '';
if (node !== 'v24.16.0' || cp !== 'cp (GNU coreutils) 9.4')
  throw new Error(`Node v24.16.0 and GNU cp 9.4 only; here ${node}, ${cp}`);
const root = mkdtempSync(join(tmpdir(), 'project-copy-'));
try {
  const P = join(root, 'app');
  const files: Record<string, string> = {
    'app.js': 'a',
    'lib/util.js': 'l',
    'src/main.js': 's',
    'zz.txt': 'z',
    'project-copy.cjs': PROGRAM,
    'package.json': '{"name":"app"}',
    'node_modules/.rifty-install-stamp.json': '{"record":1}',
    'node_modules/.package-lock.json': '{}',
    'node_modules/leaf/index.js': '1',
    'node_modules/leaf/package.json': '{"name":"leaf"}',
    'node_modules/plain/bin/plain.js': 'p',
    'node_modules/@scope/tool/cli.js': 'c',
  };
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(P, name)), { recursive: true });
    writeFileSync(join(P, name), text);
  }
  mkdirSync(join(P, 'node_modules/.bin'));
  symlinkSync('../plain/bin/plain.js', join(P, 'node_modules/.bin/plain'));
  // npm writes no rifty record: an "installed" target gets one of its own, as rifty's install would.
  const install = (dir: string) =>
    `mkdir -p ${dir}/node_modules && echo '{"q":1}' > ${dir}/node_modules/.rifty-install-stamp.json`;
  const lines = [`# Node ${node}, ${cp}`];
  for (const cell of cells(P, join(root, 'out'), 'leaf', install))
    lines.push(
      `${cell.name}: ${cellLine(execFileSync('bash', ['-c', cell.line], { cwd: P, encoding: 'utf8' }))}`,
    );
  console.log(lines.join('\n'));
} finally {
  rmSync(root, { recursive: true, force: true });
}
