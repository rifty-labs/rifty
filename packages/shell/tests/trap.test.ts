import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/shell.ts';

it('dash runs cleanup with the original status and PID', async () => {
  const line = "owner=$$; trap 'echo clean:$?:$((owner == $$)); false' EXIT; exit 7";
  const oracle = spawnSync('/bin/dash', ['-c', line], { encoding: 'utf8' });
  expect(oracle.stdout).toBe('clean:7:1\n');
  const shell = new Shell({ fileSystem: new MemoryFsSync(), shName: 'sh' });
  expect(await shell.run(line)).toMatchObject({
    stdout: oracle.stdout,
    stderr: oracle.stderr,
    exitCode: oracle.status,
  });
});

for (const program of ['/bin/dash', '/bin/bash']) {
  const bash = program === '/bin/bash';
  it.each([
    "trap 'echo clean:$?:$v' EXIT; v=late; false",
    "trap 'echo old' 0; trap 'echo new:$?; exit 8' EXIT; exit 4",
    "trap 'echo wrong' EXIT; trap - 0; exit 3",
    "trap 'echo wrong' EXIT; exec echo replaced",
    "trap 'echo clean:$?' EXIT; set -e; false; echo wrong",
    "trap 'echo parent' EXIT; (trap 'echo sub:$?' EXIT; exit 3); echo sub=$?",
    "trap 'echo parent' EXIT; echo $(trap 'echo sub' EXIT; echo start); (echo inner)",
    "trap 'echo both' INT EXIT; trap '' INT; trap; trap - INT EXIT",
    "f() { echo clean:$?:$1; }; trap 'f ok' EXIT; exit 19",
    'owner=$$; echo $((owner == ${$})) $(echo $((owner == $$))); (echo $((owner == $$)))',
    "trap 'echo left' EXIT; trap 0; exit 7",
    "trap 'echo clean:$?; exit' EXIT; set -x; exit 7",
    "trap 'true; exit' EXIT; false",
    "trap 'false; exit' EXIT; exit 0",
    "(trap 'true; exit' EXIT; exit 7); echo sub:$?",
    "s=$(trap 'echo inner; exit 12' EXIT; exit 3); echo outer:$?/$s",
    "trap 'echo main' EXIT; trap 'echo got' INT; (trap; :); s=$(trap; :); echo \"$s\"",
    "trap 'echo main' EXIT; (true; trap; trap - INT; trap); ( ( trap ) )",
    "trap '' INT; trap '' EXIT; (trap; trap - INT; trap)",
  ])(`${program}: %s`, async (line) => {
    const oracle = spawnSync(program, ['-c', line], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin' },
    });
    const shell = new Shell({ fileSystem: new MemoryFsSync(), ...(!bash && { shName: 'sh' }) });
    const result = await shell.run(bash ? `${line}; exit $?` : line);
    expect(result).toMatchObject({
      stdout: oracle.stdout,
      stderr: oracle.stderr,
      exitCode: oracle.status,
    });
  });
}

/** `kill -INT $$` is for that shell alone: a subshell that sends it goes on, unlike under Ctrl-C. */
const LOCK = "f=lock; (trap 'rm $f; echo clean:$?' EXIT; echo x > $f; kill -INT $$; echo in";
/**
 * A live `bash -c` dies of a signal its subshell sends before it waits for that subshell, so its
 * answer is a race (#1849). Recorded with the parent waiting (`sleep .05` before the `kill`),
 * bash 5.3.9, 2026-12-28.
 */
const RECORDED: readonly (readonly [line: string, stdout: string, code: number])[] = [
  [`${LOCK}); echo after:$?; ls`, 'in\nclean:0\nafter:0\n', 0],
  [`${LOCK}; exit 3); echo after:$?; ls`, 'in\nclean:0\nafter:3\n', 0],
  [
    `trap 'echo main:$?' EXIT; ${LOCK}; exit 3) || echo or; echo after:$?; ls`,
    'in\nclean:0\nor\nafter:0\nmain:0\n',
    0,
  ],
  [
    `trap 'echo got:$?' INT; ${LOCK}; exit 3); echo after:$?; ls`,
    'in\nclean:0\ngot:3\nafter:3\n',
    0,
  ],
  [`trap 'exit 9' INT; ${LOCK}); echo after:$?; ls`, 'in\nclean:0\n', 9],
  [`trap '' INT; ${LOCK}); echo after:$?; ls`, 'in\nclean:0\nafter:0\n', 0],
  ['( (kill -INT $$; echo in); echo mid); echo after:$?', 'in\nmid\nafter:0\n', 0],
];
const LIVE: readonly string[] = [
  "trap 'echo got' INT; (trap 'echo mine' INT; kill -INT $$; echo in); echo after:$?",
  "trap 'echo main:$?' EXIT; x=$(kill -INT $$; echo in); echo after:$?",
  'echo $(kill -INT $$; echo in); echo after:$?',
  "trap 'echo main:$?; exit 5' EXIT; false; kill -INT $$; echo after",
  "trap 'echo main:$?' EXIT; f() { kill -INT $$; echo in; }; f || echo or; echo after",
];
it.each(RECORDED)('/bin/bash -c, a signal to $$: %s', async (line, stdout, code) => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  const result = await shell.run(line, { last: true });
  expect(result).toMatchObject({ stdout, stderr: '', exit: { code, signal: null } });
});
for (const [program, lines] of [
  ['/bin/dash', [...RECORDED.map(([line]) => line), ...LIVE]],
  ['/bin/bash', LIVE],
] as const)
  it.each(lines)(`${program} -c, a signal to $$: %s`, async (line) => {
    const cwd = mkdtempSync(join(tmpdir(), 'trap-'));
    const env = { PATH: '/usr/bin:/bin' };
    const oracle = spawnSync(program, ['-c', line], { encoding: 'utf8', env, cwd });
    rmSync(cwd, { recursive: true });
    const bash = program === '/bin/bash';
    const shell = new Shell({ fileSystem: new MemoryFsSync(), ...(!bash && { shName: 'sh' }) });
    const { stdout, stderr, exit } = await shell.run(line, { last: bash });
    expect({ stdout, stderr, exit }).toEqual({
      stdout: oracle.stdout,
      stderr: oracle.stderr,
      exit: { code: oracle.status, signal: oracle.signal },
    });
  });

// An interactive bash 5.3.9 on a PTY, 2026-12-27.
it.each([
  [`${LOCK}); echo after:$?`, 'in\nclean:0\n', 'SIGINT'],
  [`trap 'echo main' EXIT; ${LOCK}; exit 3) || echo or; echo after`, 'in\nclean:0\n', 'SIGINT'],
  [`trap 'echo got:$?' INT; ${LOCK}; exit 3); echo after:$?`, 'in\nclean:0\ngot:3\nafter:3\n', 0],
  ['for i in 1 2; do (kill -INT $$; echo in$i); done; echo after', 'in1\n', 'SIGINT'],
])('a typed line, a signal to $$: %s', async (line, stdout, end) => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  const result = await shell.run(line);
  expect([result.stdout, result.exit.signal ?? result.exitCode]).toEqual([stdout, end]);
  expect((await shell.run('ls; echo next')).stdout).toBe('next\n');
});

it('typed traps live across lines until exit', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect((await shell.run("trap 'echo clean:$?' EXIT")).stdout).toBe('');
  expect(await shell.run('exit 6')).toMatchObject({ stdout: 'clean:6\n', exitCode: 6 });
  expect((await shell.run('exit')).stdout).toBe('');
});

// Live bash 5.3 and dash 0.5.12, each signalling itself.
it.each([
  ["trap 'echo got:$?' INT; kill -s INT $$; echo after:$?", 'got:0\nafter:0\n', 0],
  ["trap '' INT; kill -INT $$; echo after:$?", 'after:0\n', 0],
  ["trap 'echo bad' INT; trap - INT; kill -INT $$; echo wrong", '', 130],
  [
    "trap 'echo reraised; trap - INT; kill -INT $$' INT; kill -INT $$; echo wrong",
    'reraised\n',
    130,
  ],
] as const)('signals its own sh: %s', async (line, stdout, exitCode) => {
  const shell = new Shell({ fileSystem: new MemoryFsSync(), shName: 'sh' });
  expect(await shell.run(line)).toMatchObject({ stdout, stderr: '', exitCode });
});

it('a nested sh owns its traps and PID', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  const line = `trap 'echo outside' EXIT; sh -c 'trap "echo inside" INT; kill -INT $$; test "$1" != "$$"' sh $$ && echo distinct; exit`;
  expect(await shell.run(line)).toMatchObject({
    stdout: 'inside\ndistinct\noutside\n',
    stderr: '',
    exitCode: 0,
  });
});

it('a hostless shell has its own live PID, distinct from the reserved host and jobs', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect(
    await shell.run('sleep .02 & test $$ != 1 && test $$ != $! && kill -0 $$ && echo ok; wait'),
  ).toMatchObject({ stdout: 'ok\n', stderr: '' });
});

it('a child can signal the PID its parent sh published', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  const line = `sh -c 'trap "echo got" INT; sh -c "kill -INT $$"; echo next'`;
  expect(await shell.run(line)).toMatchObject({ stdout: 'got\nnext\n', stderr: '', exitCode: 0 });
});

it('refuses unsupported signals and options by name', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  await expect(shell.run("trap 'echo x' TERM")).rejects.toMatchObject({
    feature: 'shell.trap.signal',
  });
  await expect(shell.run('trap -l INT')).rejects.toMatchObject({ feature: 'shell.trap.option' });
});

it.each([
  'true; trap -; false',
  'trap -; echo result:$?; false',
  'trap -- -; echo result:$?',
  "trap 'echo later' BAD EXIT; echo result:$?",
  "trap 'echo earlier' EXIT BAD; echo result:$?",
  "trap 'echo wrong' SIGINT",
  "trap 'echo wrong' 65",
  'trap -p; echo wrong',
  'set -e; trap -; echo wrong',
])('dash keeps EXIT on invalid trap operands: %s', async (command) => {
  const line = `trap 'echo clean:$?' EXIT; ${command}`;
  const oracle = spawnSync('/bin/dash', ['-c', line], { argv0: 'sh', encoding: 'utf8' });
  const shell = new Shell({ fileSystem: new MemoryFsSync(), shName: 'sh' });
  expect(await shell.run(line)).toMatchObject({
    stdout: oracle.stdout,
    stderr: oracle.stderr,
    exitCode: oracle.status,
  });
});

it('bash diagnoses all bad signals and continues through the list', async () => {
  const line = "trap 'echo hit:$?' BAD EXIT 65; exit";
  const oracle = spawnSync('/bin/bash', ['-c', line], { argv0: 'bash', encoding: 'utf8' });
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect(await shell.run(line)).toMatchObject({
    stdout: oracle.stdout,
    stderr: oracle.stderr.replace(/^bash: line 1: /gmu, 'bash: '),
    exitCode: oracle.status,
  });
});

it.each(['TERM', '15', 'RTMIN', 'KILL'])(
  'known but unimplemented signal %s is a named refusal',
  async (sig) => {
    const shell = new Shell({ fileSystem: new MemoryFsSync(), shName: 'sh' });
    await expect(shell.run(`trap 'echo x' ${sig}`)).rejects.toMatchObject({
      feature: 'shell.trap.signal',
    });
  },
);

// Recorded on bash 5.3.9 (-i and -c). With just `--`, 5.2.21 returns the cleanup's 0 and 1.
it.each([
  ["trap 'echo ok; exit --' EXIT; exit 7", 'ok\n', 7],
  ["trap 'false; exit --' EXIT; exit 19", '', 19],
] as const)('bash 5.3 preserves the original status: %s', async (line, stdout, exitCode) => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect(await shell.run(line)).toMatchObject({ stdout, stderr: '', exitCode });
});

// Bash 5.3.9 on a PTY. 5.2 stops on a non-number, even inside EXIT.
it.each([
  ['exit x; echo after:$?', 'x', 'after:2\n', 7],
  ['exit -- --; echo after:$?', '--', 'after:2\n', 7],
  ['exit x; exit 9', 'x', '', 9],
  ['exit x; echo after:$?; exit', 'x', 'after:2\n', 7],
  ['f() { exit x; echo after:$?; }; f', 'x', 'after:2\n', 7],
  ['(exit x; echo after:$?); echo outer:$?', 'x', 'after:2\nouter:0\n', 7],
  ['s=$(exit x; echo after:$?); echo sub:$?:$s', 'x', 'sub:0:after:2\n', 7],
  ['set -e; exit x; echo after:$?', 'x', '', 2],
] as const)('bash 5.3 invalid EXIT status: %s', async (action, word, stdout, exitCode) => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect(await shell.run(`trap '${action}' EXIT; exit 7`)).toMatchObject({
    stdout,
    stderr: `bash: exit: ${word}: numeric argument required\n`,
    exitCode,
  });
});

it('bash on a PTY keeps the subshell status when its own EXIT aborts', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect(await shell.run("(trap 'exit 1 2; echo bad' EXIT; exit 3); echo sub:$?")).toMatchObject({
    stdout: 'sub:3\n',
    stderr: 'bash: exit: too many arguments\n',
    exitCode: 0,
  });
});

for (const bash of [true, false]) {
  const program = bash ? '/bin/bash' : '/bin/dash';
  it.each([
    'echo ok; exit',
    'false; exit',
    'true; exit $?',
    'false; exit $?',
    'true; exit 0',
    'echo ok; exit 3',
    bash ? 'echo ok; exit -- 3' : 'echo ok; exit --',
    'exit 1 2; echo after:$?',
    'f() { exit 1 2; echo after:$?; }; f; echo outer',
    '(exit 1 2; echo after:$?); echo outer:$?',
    's=$(exit 1 2); echo sub:$?',
    '(trap "echo inner; exit 12" EXIT; exit 3); echo outer:$?',
    's=$(trap "echo inner; exit 12" EXIT; exit 3); echo outer:$?/$s; exit',
    's=$(trap "echo inner; exit 12" EXIT; echo main); echo outer:$?/$s; exit',
    '(s=$(trap "echo inner; exit 12" EXIT; exit 3); echo outer:$?/$s); exit',
    ...(bash
      ? ['(trap -p EXIT); s=$(true; trap -p EXIT); echo "$s"']
      : ['exit x; echo after:$?', 'exit x; exit 9', 'exit -- --; echo after:$?']),
    'trap -p EXIT',
    'trap',
    'trap - EXIT; trap; false; exit',
    'trap "echo replaced" EXIT; trap; exit',
    'missing_cleanup',
    'eval missing_cleanup',
    'echo ok\nmissing_cleanup',
    'f() { false; exit; }; f',
    'false; eval exit',
    '(false; exit); echo sub:$?; exit',
    's=$(true; exit); echo sub:$?; exit',
    'echo before; )',
  ])(`${program} EXIT action: %s`, async (action) => {
    const line = `trap '${action}' EXIT; exit 7`;
    const oracle = spawnSync(program, ['-c', line], {
      argv0: bash ? 'bash' : 'sh',
      env: { PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
    });
    const shell = new Shell({ fileSystem: new MemoryFsSync(), ...(!bash && { shName: 'sh' }) });
    expect(await shell.run(line)).toMatchObject({
      stdout: oracle.stdout,
      stderr: oracle.stderr.replace(/^(?:bash|environment): line \d+: /gmu, 'bash: '),
      exitCode: oracle.status,
    });
  });
}

// The shell ends with its line, as `-c`'s does (`last`): EXIT is part of the run.
for (const program of ['/bin/dash', '/bin/bash']) {
  const bash = program === '/bin/bash';
  it.each([
    "trap 'echo bye' EXIT; echo hi",
    "trap 'exit 3' EXIT; true",
    "trap 'echo bye:$?' EXIT; false",
    "trap 'echo once' EXIT; exit 4",
    "trap 'echo redirected' EXIT; exec > /dev/null; echo hidden",
    "f() { local file=L; trap 'echo clean:$?:$file' EXIT; exit 7; }; f",
    "f() { local file=L; trap 'echo clean:$?:$file:$1:$#' EXIT; exit 7; }; set -- a b; f q",
    "f() { local v=in; g; }; g() { local w=gg; exit 4; }; trap 'echo $v:$w' EXIT; v=out; f",
    "f() { local v=in; return 4; }; trap 'echo $?:$v' EXIT; v=out; f",
    "trap 'echo [$X]' EXIT; f() { exit 3; }; g() { X=2 f; }; X=1 g",
    "trap 'echo [$X]' EXIT; X=0; f() { false; }; set -e; X=1 f",
    "trap 'echo [$X]' EXIT; X=1 eval 'exit 3'",
    "trap 'echo clean:$?' EXIT; (exec definitely_missing) 2>/dev/null; echo $?",
    "trap 'echo clean:$?' EXIT; exec definitely_missing 2>/dev/null; echo next",
    // A path goes to execve: bash runs no EXIT when that fails, dash does.
    "trap 'echo clean:$?' EXIT; exec ./no-such 2>/dev/null; echo next",
    "trap 'echo clean:$?' EXIT; exec / 2>/dev/null; echo next",
    "trap 'echo clean:$?' EXIT; f() { exec ./no-such 2>/dev/null; }; f; echo next",
    "(trap 'echo sub:$?' EXIT; exec ./no-such 2>/dev/null; echo no); echo out:$?",
    "(trap 'echo sub:$?' EXIT; exec definitely_missing 2>/dev/null; echo no); echo out:$?",
    "s=$(trap 'echo sub:$?' EXIT; exec ./no-such 2>/dev/null); echo out:$?:$s",
    ...(bash ? [] : ["trap 'echo l; return 6' EXIT; false", 'trap "echo \'q\'" EXIT; trap; exit']),
  ])(`the last run of ${program}: %s`, async (line) => {
    const env = { PATH: '/usr/bin:/bin' };
    const oracle = spawnSync(program, ['-c', line], { encoding: 'utf8', env });
    const shell = new Shell({ fileSystem: new MemoryFsSync(), ...(!bash && { shName: 'sh' }) });
    expect(await shell.run(line, { last: true })).toMatchObject({
      stdout: oracle.stdout,
      stderr: oracle.stderr,
      exitCode: oracle.status,
    });
  });
}

// bash 5.3.9 on a PTY: `exec` that finds nothing leaves a typed shell, its traps too.
it('a typed exec that fails keeps the shell and its traps', async () => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  const line = "trap 'echo got' INT; trap 'echo bye' EXIT; exec definitely_missing; echo after:$?";
  const terminalInput = { raw: false, setRaw() {} };
  expect((await shell.run(line, { terminalInput })).stdout).toBe('after:127\n');
  expect((await shell.run('trap')).stdout).toBe(
    "trap -- 'echo bye' EXIT\ntrap -- 'echo got' SIGINT\n",
  );
});

it.each(["trap 'echo new' EXIT TERM", 'trap - EXIT TERM', "trap '' INT EXIT HUP"])(
  'a refused signal changes no trap: %s',
  async (line) => {
    const shell = new Shell({ fileSystem: new MemoryFsSync() });
    await shell.run("trap 'echo old; echo gone > lock' EXIT");
    await expect(shell.run(line)).rejects.toThrow(/shell\.trap\.signal/u);
    expect((await shell.run('trap')).stdout).toBe("trap -- 'echo old; echo gone > lock' EXIT\n");
    expect(await shell.run('exit 3; cat lock')).toMatchObject({ stdout: 'old\n', exitCode: 3 });
  },
);

// dash 0.5.12 and bash 5.3.9: what is ignored when a shell starts stays so.
it.each([
  "sh -c 'kill -INT $$; echo ok'",
  `sh -c 'trap "echo no" INT; kill -INT $$; echo ok'`,
  "sh -c 'trap - INT; kill -INT $$; echo ok'",
  "env X=1 sh -c 'kill -INT $$; echo ok'",
])('a sh inherits an ignored INT: %s', async (line) => {
  const shell = new Shell({ fileSystem: new MemoryFsSync() });
  expect(await shell.run(`trap '' INT; ${line}; echo after:$?`)).toMatchObject({
    stdout: 'ok\nafter:0\n',
    stderr: '',
  });
});
