import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { createShellChildCommands } from '../src/child-commands.ts';
import { Shell } from '../src/index.ts';

const env = { PATH: 'first:second:/usr/bin:/bin', HOME: '/home/u' };
const main =
  'echo "$0|$#|$1|$2|$BASH|${BASH_SOURCE[0]}|$LINENO"\nsource ./lib.sh nested\n. ./lib.sh dot\necho "$0|$1|$BASH_SOURCE|$LINENO"\n';
// The owner's bit decides: `chmod u-x` leaves the others' (0655).
const mode = (file: string) =>
  file === 'first/launch'
    ? 0o655
    : file.endsWith('no-x') || file === 'first/denied'
      ? 0o644
      : 0o755;
const contents: Record<string, string> = {
  'first/launch': '#!/bin/bash\necho "first:$0:$BASH_SOURCE"\n',
  'second/launch': '#!/bin/bash\necho "second:$0:$BASH_SOURCE"\n',
  'first/denied': '#!/bin/bash\necho ran\n',
  'finds.sh':
    '#!/bin/bash\nfor name in denied ./first/denied launch; do\n  which $name || echo "which $?"\n  command -v $name || echo "command $?"\ndone\n',
  'build.sh': `#!/bin/bash\n${main}`,
  'lib.sh': 'echo "$0|$1|$BASH_SOURCE|$LINENO"\n',
  'node_modules/.bin/tool': `#!/usr/bin/env bash\n${main}`,
  'no-x': `#!/bin/bash\n${main}`,
  'env-no-x': `#!/usr/bin/env bash\n${main}`,
  direct: '#!/usr/bin/bash -e\nfalse\necho late\n',
  split: '#!/usr/bin/env -S bash -e\nfalse\necho late\n',
  options: '#!/bin/bash -e\nfalse\necho late\n',
  crlf: '#!/bin/bash\r\necho ok\r\n',
  bom: '\ufeff#!/bin/bash\necho ok\n',
  bad: '#!/bin/bash\ntrue\nmissing_xyz\n',
  unset: '#!/bin/bash\nset -u\necho "$missing"\n',
  syntax: '#!/bin/bash\necho early; fi\n',
  unsafe: '#!/bin/bash\necho bad > leaked\nif false; then declare -A x; fi\n',
  colors: `#!/bin/bash
RED='\\033[0;31m' OFF='\\e[0m'
echo -e "\${RED}red\${OFF} \\x1b[1mbold\\E[m" '\\0101 \\101 \\xg \\q \\\\n \\a\\b\\f\\v|'
echo -e '\\0342\\0234\\0223 \\xe2\\x9c\\x93' 'end\\'
echo -e 'one\\ctwo' three
echo "\${RED}plain"
printf "\\e[32m%s\\033[0m\\a\\b\\f\\v\\n" ok
`,
  outer: '#!/bin/bash\necho before\nsource ./unsafe\n',
};
function machine() {
  const fs = new MemoryFsSync();
  fs.loadFixture(Object.fromEntries(Object.entries(contents).map(([f, t]) => [`/work/${f}`, t])));
  for (const file of Object.keys(contents)) fs.chmodSync(`/work/${file}`, mode(file));
  const at = { cwd: '/work', env, programs: [] };
  const commands = createShellChildCommands({ fileSystem: () => fs });
  async function run(file: string, args: string[]) {
    const found = commands.lookup(file, args, at);
    if (found.kind === 'error') return { error: found.code };
    if (found.kind !== 'program' && found.kind !== 'sh') throw new Error(found.kind);
    let stdout = '';
    let stderr = '';
    const result = await found.run({
      ...at,
      stdout: {
        write: (b) => {
          stdout += Buffer.from(b).toString();
        },
      },
      stderr: {
        write: (b) => {
          stderr += Buffer.from(b).toString();
        },
      },
      spawn: async () => {
        throw Error('unexpected external process');
      },
    });
    return { stdout, stderr, status: result.code };
  }
  return { fs, run, terminal: new Shell({ cwd: at.cwd, env, fileSystem: fs }) };
}

it.runIf(process.platform === 'linux')(
  'matches Linux on explicit files, execvp, script spelling, bytes and execute bits',
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rifty-bash-'));
    try {
      for (const [f, t] of Object.entries(contents)) {
        const file = join(cwd, f);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, t);
        chmodSync(file, mode(f));
      }
      const { run } = machine();
      for (const [file, ...args] of [
        ['bash', 'launch'],
        ['launch'],
        ['bash', '-c', 'launch'],
        ['bash', '-c', 'source unset'],
        ['bash', '-c', './no-x'],
        ['sh', '-c', './no-x'],
        ['./first/launch'],
        ['./finds.sh'],
        ['sh', '-c', 'for n in denied ./first/denied launch; do which $n; command -v $n; done'],
        ['sh', '-c', 'denied'],
        ['sh', '-c', 'exec denied'],
        ['sh', '-c', 'exec ./first/denied'],
        ['bash', 'build.sh', 'a', 'b c'],
        ['/bin/bash', '-e', './build.sh', 'a', ''],
        ['bash', '--', './build.sh', 'a'],
        ['bash', '-ux', 'no-x', 'a', 'b'],
        ['bash', 'no-x'],
        ['bash', './env-no-x'],
        ['bash', 'bad'],
        ['bash', 'unset'],
        ['bash', 'syntax'],
        ['bash', 'crlf'],
        ['bash', 'bom'],
        ['bash', 'absent'],
        ['bash', 'node_modules'],
        ['./build.sh', 'a', 'b c'],
        ['./node_modules/.bin/tool', 'a', 'b c'],
        ['./direct'],
        ['./options'],
        ['./split'],
        ['./colors'],
        ['./no-x'],
        ['./env-no-x'],
        ['./crlf'],
        ['./bom'],
      ]) {
        const r = spawnSync(file!, args, {
          cwd,
          encoding: 'utf8',
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const expected = r.error
          ? { error: (r.error as NodeJS.ErrnoException).code }
          : { stdout: r.stdout, stderr: r.stderr, status: r.status };
        expect.soft(await run(file!, args), [file, ...args].join(' ')).toEqual(expected);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
);

it('parses each file in full when opened', async () => {
  for (const [file, prefix] of [
    ['unsafe', ''],
    ['outer', 'before\n'],
  ] as const) {
    const { run, fs } = machine();
    const result = await run('bash', [file]);
    expect(result.stdout).toBe(prefix);
    expect(result.stderr).toContain('declare');
    expect(fs.existsSync('/work/leaked')).toBe(false);
  }
});

it('the terminal resolves the same files, including a PATH launcher', async () => {
  const { terminal } = machine();
  for (const line of [
    'bash build.sh a b',
    './build.sh a b',
    'PATH=node_modules/.bin:$PATH tool a b',
  ]) {
    const r = await terminal.run(line);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('|2|a|b|');
  }
  expect(await terminal.run('launch')).toMatchObject({
    exitCode: 0,
    stdout: 'second:second/launch:second/launch\n',
  });
  expect(await terminal.run('./no-x')).toMatchObject({
    exitCode: 126,
    stderr: './no-x: Permission denied\n',
  });
  expect(await terminal.run('./crlf')).toMatchObject({
    exitCode: 126,
    stderr: './crlf: /bin/bash^M: bad interpreter: No such file or directory\n',
  });
});
