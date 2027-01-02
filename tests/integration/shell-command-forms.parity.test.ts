/**
 * With no signal at all: each command of a fixed list, in each form of the shell over it, against live
 * bash and dash: what it prints, `$?`, the cwd and a variable of the shell after it, the files. The
 * shell has a foreground, as in the terminal. A change of how commands take signals once moved `cd`
 * of a `( )` to the shell around it, past every test, as none of them had one (A33).
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Shell } from '../../packages/shell/src/index.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';
import { ForegroundPrograms } from '../../packages/workbench/src/glue/foreground-programs.ts';
import { liveReadings } from './live-readings.ts';

const COMMANDS = [
  'cd sub',
  'cd',
  'pwd',
  'echo hi',
  'false',
  'export V=2',
  'V=3',
  'read V < a',
  'test -f a',
  'ls',
  'cat a',
  'cp a z',
  'mv c d',
  'rm -r sub',
  'mkdir m',
  'grep q a',
  'find . -name a -exec cat {} \\;',
  'sort a',
  'git add c',
  'git log -1 --format=%s',
  'env V=9 sh -c "echo \\$V"',
  'xargs echo < a',
  'sh -c "cd sub; pwd; exit 3"',
];
/** `%` is the command. */
const FORMS = {
  'by itself': '%',
  '( )': '( % )',
  '$( )': 'x=$( % ); echo "<$x>"',
  'a function': 'f() { %; }; f',
  'a ( ) after cd': '(cd sub; cd ..; %)',
  env: 'env W=1 %',
  command: 'command %',
  'a pipeline, left': '% | cat',
  'a pipeline, right': 'echo in | %',
  '&& ||': '% && echo yes || echo no',
  '& wait': '% & wait',
  "trap '' INT": "trap '' INT; %",
};
const AFTER = '; echo "st=$? V=$V"; pwd';
const FILES = { a: 'x\nx\nz\n', c: 'c\n', 'sub/s': 's\n' };
const ENV = {
  PATH: '/usr/bin:/bin',
  V: '1',
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@b.c',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@b.c',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
const SETUP = 'git init -q -b main; git add a sub; git commit -q -m first';
const LAST = '; git status --short';

let root = '';
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'command-forms-'));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

let serial = 0;
function live(shell: 'bash' | 'sh', line: string) {
  const dir = join(root, `${++serial}`);
  mkdirSync(join(dir, 'sub'), { recursive: true });
  for (const [path, text] of Object.entries(FILES)) writeFileSync(join(dir, path), text);
  const env = { ...ENV, HOME: join(dir, 'sub'), GIT_CEILING_DIRECTORIES: root };
  const run = (text: string) =>
    spawnSync(shell, ['-c', text], { cwd: dir, env, input: '', encoding: 'utf8' });
  const git = line.includes('git');
  if (git) run(SETUP);
  const { stdout, status } = run(line);
  const files = tree(
    (at) => readdirSync(join(dir, at)),
    (at) => statSync(join(dir, at)).isDirectory(),
    (at) => readFileSync(join(dir, at), 'utf8'),
  );
  const staged = git ? run(`cd ${dir}${LAST}`).stdout : '';
  return { stdout: stdout.replaceAll(dir, '/w'), status, files, staged };
}

async function rifty(shell: 'bash' | 'sh', line: string) {
  const fs = linkView(new MemoryFsSync());
  setSyncMirror(fs);
  fs.mkdirSync('/w/sub', { recursive: true });
  for (const [path, text] of Object.entries(FILES))
    fs.writeFileSync(`/w/${path}`, new TextEncoder().encode(text));
  const at = { cwd: '/w', env: { ...ENV, HOME: '/w/sub' }, fileSystem: fs };
  const git = line.includes('git');
  if (git) await new Shell(at).run(SETUP);
  const typed = new Shell(at);
  const control = new AbortController();
  // bash's is the typed line itself.
  const text = shell === 'bash' ? line : `sh -c '${line.replaceAll("'", "'\\''")}'`;
  const { stdout, exitCode: status } = await typed.run(text, {
    foreground: new ForegroundPrograms(() => control.abort()),
    signal: control.signal,
    awaitAbortSettlement: true,
  });
  const files = tree(
    (path) => fs.readdirSync(`/w${path}`).map(({ name }) => name),
    (path) => fs.statSync(`/w${path}`).isDirectory,
    (path) => new TextDecoder().decode(fs.readFileBytesSync(`/w${path}`)),
  );
  const staged = git ? (await new Shell(at).run(`cd /w${LAST}`)).stdout : '';
  return { stdout, status, files, staged };
}

function tree(
  list: (at: string) => string[],
  isDirectory: (at: string) => boolean,
  text: (at: string) => string,
  at = '',
): string[] {
  return list(at)
    .filter((name) => name !== '.git')
    .sort()
    .flatMap((name) => {
      const path = `${at}/${name}`;
      if (!isDirectory(path)) return [`${path}: ${text(path)}`];
      return [`${path}/`, ...tree(list, isDirectory, text, path)];
    });
}

const readings = liveReadings<ReturnType<typeof live>>(
  join(import.meta.dirname, 'fixtures/shell-command-forms.json'),
);

describe.each(['bash', 'sh'] as const)('%s', (shell) => {
  it.each(Object.entries(FORMS))('each command in %s', async (_, form) => {
    for (const command of COMMANDS) {
      // `env V=3` prints the environment; `env test` is a named refusal (shell.md).
      if (form.startsWith('env') && /^(V=|test )/.test(command)) continue;
      const line = form.replaceAll('%', () => command) + AFTER;
      expect({ line, ...(await rifty(shell, line)) }).toEqual({
        line,
        ...(await readings.expected(`${shell}: ${line}`, () => live(shell, line))),
      });
    }
  });
});
