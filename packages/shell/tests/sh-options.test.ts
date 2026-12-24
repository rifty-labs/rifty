import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseShInvocation } from '../src/sh-invocation.ts';

const script = 'printf "<%s>" "$0" "$@"';
const options: string[][] = [
  ['+', 'file', 'tail'],
  ['+', '+e', 'file'],
  ['+e', 'file'],
  ['+x', 'file'],
  ['--', '-e', 'arg'],
  ['-', '+e', 'arg'],
  ['-', '--', 'file'],
  ['--', '-', 'file'],
  ['+', '--', '+', 'file'],
  ['file', '-e'],
  ['--', '-c', 'arg'],
];
it.each(options.map((argv) => ({ argv })))('selects the same input as dash $argv', ({ argv }) => {
  const invocation = parseShInvocation(argv);
  if (invocation.kind !== 'file') throw new Error('expected file');
  if (process.platform !== 'linux') return;
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-sh-options-'));
  try {
    for (const name of ['file', '+', '-e', '+e', '+x', '--', '-', '-c'])
      writeFileSync(join(cwd, name), script);
    const r = spawnSync('/bin/dash', argv, { cwd, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect([invocation.file, ...invocation.args].map((s) => `<${s}>`).join('')).toBe(r.stdout);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
it.each([['-c'], ['+', '-c'], ['-c', '--'], ['-c', '-'], ['-c', '+e']].map((flags) => ({ flags })))(
  'selects -c text after options $flags',
  ({ flags }) => {
    const args = [...flags, 'echo yes'];
    if (process.platform === 'linux')
      expect(spawnSync('/bin/dash', args, { encoding: 'utf8' }).stdout).toBe('yes\n');
    expect(parseShInvocation(args)).toMatchObject({ kind: 'line', line: 'echo yes' });
  },
);
it.each([
  { argv: ['-ec', 'line', 'zero', 'a'], options: ['errexit'] },
  { argv: ['-c', '-xu', '+u', 'line', 'zero', 'a'], options: ['xtrace'] },
  { argv: ['-o', 'errexit', '-fc', '--', 'line', 'zero', 'a'], options: ['errexit', 'noglob'] },
])('sh -c with options and parameters $argv', ({ argv, options }) => {
  expect(parseShInvocation(argv)).toEqual({
    ...{ kind: 'line', line: 'line', zero: 'zero', params: ['a'] },
    options: new Set(options),
  });
});
it.each(['-e', '-x', '-s', '-sc', '-z'])(
  'refuses unsupported option %s before treating the next word as a file',
  (flag) => {
    expect(() => parseShInvocation(['+', flag, 'file'])).toThrow('sh.invocation');
  },
);
