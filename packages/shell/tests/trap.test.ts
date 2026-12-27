import { spawnSync } from 'node:child_process';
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
      stderr: oracle.stderr.replace(/^bash: line \d+: /gmu, 'bash: '),
      exitCode: oracle.status,
    });
  });
}
