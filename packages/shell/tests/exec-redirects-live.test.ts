/**
 * What `exec` changed in a command with redirects of its own, once that command ended: every form
 * of redirect × every command that can hold an `exec`, next to live dash (a sh file) and bash
 * (a typed line).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { Shell } from '../src/shell.ts';
import { shProcess } from './_sh-handoff.ts';

const root = mkdtempSync(join(tmpdir(), 'rifty-exec-fds-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const EXECS = [
  ...['exec >in', 'exec 2>in', 'exec >in 2>&1', 'exec 2>&1'],
  ...['exec 3>in', 'exec 3>&-', 'exec <i'],
];
/** What the shell's descriptors are before: apart, one file, one device. */
const BEFORE = ['', 'exec 2>&1', 'exec 3>three 2>/dev/null'];
/** Where each descriptor leads after. */
const AFTER = 'echo "st $?"; echo out; echo err >&2; echo third >&3; read l; echo "read $l"';

const HOLDERS: Readonly<Record<string, (exec: string, redirects: string) => string>> = {
  group: (exec, to) => `{ ${exec}; } ${to}`,
  function: (exec, to) => `f() { ${exec}; }\nf ${to}`,
  eval: (exec, to) => `eval '${exec}' ${to}`,
  '.': (exec, to) => `echo '${exec}' >e; . ./e ${to}`,
  while: (exec, to) => `n=; while [ -z "$n" ]; do ${exec}; n=1; done ${to}`,
  until: (exec, to) => `n=; until [ -n "$n" ]; do ${exec}; n=1; done ${to}`,
  for: (exec, to) => `for n in 1; do ${exec}; done ${to}`,
  case: (exec, to) => `case x in x) ${exec};; esac ${to}`,
  if: (exec, to) => `if :; then ${exec}; fi ${to}`,
  '( )': (exec, to) => `( ${exec} ) ${to}`,
};
const REDIRECTS = [
  ...['>f', '2>f', '3>f', '>&2', '2>&1', '>&3', '>&-', '3>&-', '<j', '<<E\nbody\nE'],
  ...['>>f', '>|f', '<&3', '2>&9', '2>f 2>&9'],
  // Onto itself: nothing changes.
  ...['>&1', '2>&2', '3>&3'],
  // One number twice; the second fails.
  ...['>f >g', '>f >&2', '2>f 2>&2', '>f 2>nodir/x', '>f <absent'],
];
const BASH = ['>&f', '&>f', '>&/dev/null', '&>/dev/null', '&>>f'];
/** An inner and an outer command that change one number. */
const PAIRS = ['>f', '>&2', '2>&1', '>&-', '3>f'].flatMap((inner, _at, all) =>
  all.map((outer) => [inner, outer] as const),
);

const FILES = { i: 'i1\ni2\n', j: 'j1\nj2\n' };
const MADE = ['f', 'g', 'in', 'three'];
const INPUT = 'typed\nmore\n';
let made = 0;
/** Declared: of a closed descriptor's copy (`2>&9`) dash says nothing where `2` was closed first. */
const UNSAID = /^\.\/t\.sh: \d+: (?:eval: |\.\/e: )?[19]: Bad file descriptor\n/gmu;

function live(shell: string, text: string) {
  const cwd = join(root, `${made++}`);
  mkdirSync(cwd);
  try {
    for (const [name, body] of Object.entries(FILES)) writeFileSync(join(cwd, name), body);
    writeFileSync(join(cwd, 't.sh'), text);
    const env = { PATH: '/usr/bin:/bin' };
    const ran = spawnSync(shell, ['./t.sh'], { cwd, env, input: INPUT, encoding: 'utf8' });
    const read = (name: string) =>
      existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : undefined;
    const [out, err, ...files] = [ran.stdout, ran.stderr, ...MADE.map(read)].map((each) =>
      shell.endsWith('dash') ? each?.replace(UNSAID, '') : each,
    );
    return { out: out!, err: err!, status: ran.status, files };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function vfs(text: string) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/w', { recursive: true });
  const encoder = new TextEncoder();
  for (const [name, body] of Object.entries({ ...FILES, 't.sh': text }))
    fs.writeFileSync(`/w/${name}`, encoder.encode(body));
  const read = (name: string) =>
    fs.existsSync(`/w/${name}`)
      ? new TextDecoder().decode(fs.readFileBytesSync(`/w/${name}`))
      : undefined;
  return { fs, files: () => MADE.map(read) };
}

/** bash names the file and the line, a typed line's shell itself. */
const plain = (text: string | undefined) =>
  text?.replace(/^(?:\.\/t\.sh: (?:eval: )?line \d+: |\.\/e: line \d+: |bash: |\.\/e: )/gmu, '');

async function sh(text: string) {
  const { fs, files } = vfs(text);
  const env = { PATH: '/usr/bin:/bin' };
  const [status, out, err] = await shProcess(fs, ['./t.sh'], { cwd: '/w', env, input: INPUT });
  const said = (text: string | undefined) => text?.replace(UNSAID, '');
  return { out: said(out)!, err: said(err)!, status, files: files().map(said) };
}

async function typed(text: string) {
  const { fs, files } = vfs(text);
  const shell = new Shell({ cwd: '/w', env: { PATH: '/usr/bin:/bin' }, fileSystem: fs });
  let rest: Uint8Array | null = new TextEncoder().encode(INPUT);
  const read = async (_signal?: AbortSignal, length = 1 << 16) => {
    const chunk: Uint8Array | null = rest?.length ? rest.slice(0, length) : null;
    rest = rest?.slice(length) ?? null;
    return chunk;
  };
  const ran = await shell.run(text, { stdin: { read } });
  await shell.dispose();
  return { out: ran.stdout, err: ran.stderr, status: ran.exitCode, files: files() };
}

const scripts = (command: (exec: string) => string): string[] =>
  EXECS.flatMap((exec) =>
    BEFORE.map((before) => `${before}\n${command(exec)}\n${AFTER}\n`.trimStart()),
  );

type Ran = ReturnType<typeof live>;
const bare = ({ out, err, status, files }: Ran) => [
  plain(out),
  plain(err),
  status,
  files.map(plain),
];

async function same(texts: readonly string[], shell: 'dash' | 'bash') {
  const ours: unknown[] = [];
  for (const text of texts)
    ours.push([text, shell === 'dash' ? await sh(text) : bare(await typed(text))]);
  const theirs = texts.map((text) => {
    const ran = live(`/bin/${shell}`, text);
    return [text, shell === 'dash' ? ran : bare(ran)];
  });
  expect(ours).toEqual(theirs);
}

describe.runIf(process.platform === 'linux').each(['dash', 'bash'] as const)('%s', (shell) => {
  const forms = shell === 'bash' ? [...REDIRECTS, ...BASH] : REDIRECTS;
  describe.each(Object.keys(HOLDERS))('%s', (holder) => {
    it.each(forms.map((form) => [form]))('%s', async (form) => {
      await same(
        scripts((exec) => HOLDERS[holder]!(exec, form)),
        shell,
      );
    });
  });
  it.each(PAIRS)('a group with %s in one with %s', async (inner, outer) => {
    await same(
      scripts((exec) => `{ { ${exec}; } ${inner}; } ${outer}`),
      shell,
    );
  });
});

// `<>` opens for both: a gap of the shell's, whatever command has it.
it('`<>` is refused by name', async () => {
  for (const holder of Object.values(HOLDERS))
    expect((await sh(holder('exec >in', '<>f'))).err).toMatch(/shell\.fd-redirect/u);
});
