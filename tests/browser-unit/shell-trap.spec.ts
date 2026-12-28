import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  execLineUntil,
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

// bash 5.3.9 on its own PTY: `ab` is entered, then the key; `cd` and `^D` only where it reads on.
test('a key while the shell itself or its exec reads the terminal', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-own-read', template: 'hidden-empty' });
  const press = (line: string, more: Parameters<typeof execLineKeys>[2] = []) =>
    execLineKeys(page, line, [
      { after: 'READY', key: 'ab\r' },
      { after: 'ab\r\n', key: '\x03' },
      ...more,
    ]);
  try {
    for (const read of ['. /dev/stdin', 'exec cat'])
      expect.soft(await press(`echo READY; x=$(${read}); echo no`), read).toEqual({
        out: 'READY\nab\r\n^C',
        exit: { code: null, signal: 'SIGINT' },
      });
    const acts = (read: string) =>
      `trap 'echo got:$?' INT; echo READY; x=$(${read}); echo "$?[$x]"`;
    expect.soft(await press(acts('exec cat'))).toEqual({
      out: 'READY\nab\r\n^Cgot:130\n130[ab]\n',
      exit: { code: 0, signal: null },
    });
    expect.soft(await press(acts('</dev/stdin'), [{ after: '^C', key: 'cd\r\x04' }])).toEqual({
      out: 'READY\nab\r\n^Ccd\r\ngot:0\n0[ab\ncd]\n',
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

// dash 0.5.12 and an interactive bash 5.3.9, each on its own PTY, 2026-12-27.
test('Ctrl-C reaches every shell that waits', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-group', template: 'hidden-empty' });
  const interrupt = async (line: string) => {
    const { out, exit } = await execLineKeys(page, line, [{ after: 'READY', key: '\x03' }]);
    return [out.replace('READY\n^C', ''), exit.signal ?? exit.code];
  };
  try {
    await writeOwnerFile(
      page,
      '/scratch/wait.cjs',
      "console.error('READY'); setInterval(() => {}, 1000)",
    );
    const got = "trap 'echo got:$?' INT; ";
    for (const [script, ...expected] of [
      [`${got}(node wait.cjs; echo no); echo after:$?`, 'got:130\nafter:130\n', 0],
      [`${got}x=$(node wait.cjs); echo after:$?`, 'got:130\nafter:130\n', 0],
      [`${got}node wait.cjs | cat; echo after:$?`, 'got:130\nafter:130\n', 0],
      [`${got}sh -c 'node wait.cjs; echo no'; echo after:$?`, 'got:130\nafter:130\n', 0],
      ["trap 'echo got; exit 5' INT; echo READY; while :; do :; done", 'got\n', 5],
      // Without an action it dies of the key, after the sh that has one.
      [`sh -c 'trap "echo in; exit 6" INT; node wait.cjs'; echo no`, 'in\n', 'SIGINT'],
      ["(trap 'echo in; exit 6' INT; node wait.cjs); echo no", 'in\n', 'SIGINT'],
      // The key comes before `sleep` starts.
      [`sh -c 'trap "echo in; exit 6" INT; (echo READY; sleep 5)'; echo no`, 'in\n', 'SIGINT'],
      ["trap '' INT; sh -c 'echo READY; sleep .5; echo in'; echo after:$?", 'in\nafter:0\n', 0],
    ] as const) {
      await writeOwnerFile(page, '/scratch/group.sh', script);
      for (const line of ['sh group.sh', "sh -c '. ./group.sh'"])
        expect.soft(await interrupt(line), `${line}: ${script}`).toEqual(expected);
    }
    for (const [line, ...expected] of [
      ["(trap 'rm lock' EXIT; echo busy > lock; node wait.cjs); echo no", '', 'SIGINT'],
      ["trap 'echo got' INT; echo READY; for i in 1 2; do sleep 5; echo no; done", '', 'SIGINT'],
      ["trap - INT; for i in 1 2; do sh -c 'node wait.cjs'; echo no; done", '', 'SIGINT'],
    ] as const) {
      expect.soft(await interrupt(line), line).toEqual(expected);
    }
    expect((await execLine(page, 'echo lock*')).out).toBe('lock*\n');
  } finally {
    await closeOwner(page);
  }
});

// The same shells, 2026-12-27.
test('a sh without an INT action dies of the key, however its child takes it', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'trap-none', template: 'hidden-empty' });
  const interrupt = async (line: string) => {
    const { out, exit } = await execLineKeys(page, line, [{ after: 'READY', key: '\x03' }]);
    return [out.replace('READY\n^C', ''), exit.signal ?? exit.code];
  };
  try {
    await writeOwnerFile(
      page,
      '/scratch/wait.cjs',
      "console.error('READY'); setInterval(() => {}, 1000)",
    );
    await writeOwnerFile(
      page,
      '/scratch/serve.cjs',
      `process.on('SIGINT', () => {
  console.log('closing');
  setTimeout(() => { console.log('closed'); process.exit(+process.argv[2]) }, 50);
});
console.error('READY'); setInterval(() => {}, 1000)`,
    );
    for (const [script, out] of [
      ["sh -c 'node wait.cjs; echo no'; echo no", ''],
      ["trap 'echo no' INT; trap - INT; sh -c 'node wait.cjs; echo no'; echo no", ''],
      ["sh -c 'node serve.cjs 0; echo no'; echo no", 'closing\nclosed\n'],
      ["x=$(sh -c 'node serve.cjs 0 >&2; echo no'); echo no", 'closing\nclosed\n'],
    ] as const) {
      await writeOwnerFile(page, '/scratch/none.sh', script);
      expect.soft(await interrupt('sh none.sh'), script).toEqual([out, 'SIGINT']);
    }
    // A listener for INT takes no other signal.
    await writeOwnerFile(
      page,
      '/scratch/term.sh',
      `trap 'echo no' INT; sh -c 'trap "echo no" INT; node wait.cjs; echo no'; echo no`,
    );
    expect
      .soft(await execLineUntil(page, 'sh term.sh', 'READY\n'))
      .toEqual({ out: 'READY\n', exit: { code: null, signal: 'SIGTERM' } });
    // Interactive bash runs no EXIT of a $( ) that dies with its child.
    expect
      .soft(
        await interrupt(
          "trap 'echo got' INT; echo keep > kept; x=$(trap 'echo cap; rm kept' EXIT; node wait.cjs); echo after:$?:$x; trap - INT; cat kept",
        ),
      )
      .toEqual(['got\nafter:130:\nkeep\n', 0]);
    // A key in the words of a stage: its command never starts, its file stays.
    expect
      .soft(
        await interrupt(
          `trap 'echo got' INT; echo SAFE > kept; echo a | grep "$(node wait.cjs)" > kept; echo after:$?; trap - INT; cat kept`,
        ),
      )
      .toEqual(['after:130\nSAFE\n', 0]);
    // Its program reads the name of its file in its own process.
    expect
      .soft(
        await interrupt(
          `trap 'echo got' INT; echo SAFE > kept; cat wait.cjs > "$(node wait.cjs)kept"; echo after:$?; trap - INT; cat kept`,
        ),
      )
      .toEqual(['after:130\nSAFE\n', 0]);
    // The action comes before what the words are for.
    await writeOwnerFile(
      page,
      '/scratch/ls.cjs',
      "console.log('kept'); console.error('READY'); setInterval(() => {}, 1000)",
    );
    for (const body of [
      'for f in $(node ls.cjs); do rm $f; done',
      'f() { rm $1; }; f $(node ls.cjs)',
      '{ rm kept; } > "$(node ls.cjs)f"',
    ])
      expect
        .soft(
          await interrupt(
            `sh -c 'echo SAFE > kept; trap "echo got >&2; exit 5" INT; ${body}'; echo $?; cat kept`,
          ),
          body,
        )
        .toEqual(['got\n5\nSAFE\n', 0]);
    // The ( ) goes on where its program handled the key.
    for (const code of [0, 3])
      expect
        .soft(
          await interrupt(
            `(trap 'rm lock; echo clean' EXIT; echo > lock; node serve.cjs ${code}; echo in:$?); echo after:$?`,
          ),
        )
        .toEqual([`closing\nclosed\nin:${code}\nclean\nafter:0\n`, 0]);
    expect((await execLine(page, 'echo lock*; ps | grep -c "none\\|serve\\|wait"')).out).toBe(
      'lock*\n0\n',
    );
  } finally {
    await closeOwner(page);
  }
});
