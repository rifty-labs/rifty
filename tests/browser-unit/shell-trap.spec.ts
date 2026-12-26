import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

test('Ctrl-C in a cleanup script on the Workbench terminal', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-int', template: 'hidden-empty' });
  try {
    const script = [
      'file=lock.$$',
      'echo busy > "$file"',
      'trap \'echo clean:$?; rm "$file"\' EXIT',
      "trap 'echo got:$?; exit 9' INT",
      'echo READY',
      'sleep 10',
      'echo wrong',
    ].join('\n');
    await writeOwnerFile(page, '/scratch/clean.sh', script);
    const interrupt = (line: string) => execLineKeys(page, line, [{ after: 'READY', key: '\x03' }]);
    for (const line of ['sh clean.sh', "sh -c ' . ./clean.sh'"]) {
      const result = await interrupt(line);
      expect
        .soft(result, line)
        .toEqual({ out: 'READY\n^Cgot:130\nclean:9\n', exit: { code: 9, signal: null } });
      expect.soft((await execLine(page, 'echo lock.*')).out).toBe('lock.*\n');
    }
    expect(
      await interrupt(
        `sh -c 'trap "echo wrong" INT; trap - INT; echo READY; sleep 10; echo wrong'`,
      ),
    ).toEqual({ out: 'READY\n^C', exit: { code: null, signal: 'SIGINT' } });
    expect(
      await interrupt(`sh -c "trap '' INT; echo READY; sleep .5; echo survived:\\$?"`),
    ).toEqual({ out: 'READY\n^Csurvived:0\n', exit: { code: 0, signal: null } });
  } finally {
    await closeOwner(page);
  }
});

test('the shell PID as seen by its Node child', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-pid', template: 'hidden-empty' });
  try {
    await writeOwnerFile(
      page,
      '/scratch/pid.cjs',
      'console.log([process.ppid === +process.argv[2], process.ppid !== +process.argv[3]].join(" "))',
    );
    await writeOwnerFile(page, '/scratch/pid.sh', 'node pid.cjs $$ "$1"; echo done');
    for (const line of [
      'node pid.cjs $$',
      'sh pid.sh $$',
      'sh -c \'node pid.cjs $$ "$1"; echo done\' sh $$',
      "sh -c 'sh pid.sh $$'",
    ]) {
      expect
        .soft((await execLine(page, line)).out, line)
        .toBe(`true true\n${line.startsWith('node') ? '' : 'done\n'}`);
    }
  } finally {
    await closeOwner(page);
  }
});

// dash 0.5.12 on a fresh PTY. A foreground Node that handles the key exits before the shell action.
test('INT waits for the foreground child, then restores its status', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-child', template: 'hidden-empty' });
  try {
    await writeOwnerFile(
      page,
      '/scratch/child.cjs',
      `
      process.on('SIGINT', () => { console.log('node'); process.exit(4) });
      console.log('READY');
      setInterval(() => {}, 1000);
    `,
    );
    for (const [cmd, expected] of [
      ['node child.cjs', 'node\ngot:4\nafter:4\n'],
      ['echo READY; read x', 'got:1\nafter:1\n'],
      ['echo READY; sleep 5', 'got:130\nafter:130\n'],
    ]) {
      await writeOwnerFile(
        page,
        '/scratch/continue.sh',
        `trap 'echo got:$?' INT; ${cmd}; echo after:$?`,
      );
      for (const line of ['sh continue.sh', "sh -c '. ./continue.sh'"]) {
        const run = await execLineKeys(page, line, [{ after: 'READY', key: '\x03' }]);
        expect
          .soft(run, `${line} ${cmd}`)
          .toEqual({ out: `READY\n^C${expected}`, exit: { code: 0, signal: null } });
      }
    }
  } finally {
    await closeOwner(page);
  }
});

// Interactive bash 5.3 on its own PTY. The shell itself gets the key during read.
test('a typed INT action can return to read', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-read', template: 'hidden-empty' });
  try {
    const result = await execLineKeys(
      page,
      "trap 'echo got:$?' INT; echo READY; false; read x; echo after:$?:$x",
      [
        { after: 'READY', key: '\x03' },
        { after: 'got:', key: 'value\n' },
      ],
    );
    expect(result).toEqual({
      out: 'READY\n^Cgot:1\nvalue\r\nafter:0:value\n',
      exit: { code: 0, signal: null },
    });
  } finally {
    await closeOwner(page);
  }
});

test('a child process can catch SIGINT and re-raise after resetting', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-reraise', template: 'hidden-empty' });
  try {
    await writeOwnerFile(
      page,
      '/scratch/reraise.sh',
      `trap 'echo caught; trap - INT; kill -INT $$' INT
trap 'echo wrong' EXIT
echo READY
sleep 5
`,
    );
    for (const line of ['sh reraise.sh', "sh -c '. ./reraise.sh'"]) {
      const result = await execLineKeys(page, line, [{ after: 'READY', key: '\x03' }]);
      expect
        .soft(result, line)
        .toEqual({ out: 'READY\n^Ccaught\n', exit: { code: null, signal: 'SIGINT' } });
    }
  } finally {
    await closeOwner(page);
  }
});
