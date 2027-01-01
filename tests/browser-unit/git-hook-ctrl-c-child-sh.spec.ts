/**
 * Ctrl-C in the Workbench terminal over a sh that traps INT and runs `git commit`, the sh a process of
 * its own: a program's `sh -c`, or a `#!/bin/sh` file typed at the prompt. git dies of the key while
 * its hook's program catches it, nothing is committed, the sh's trap runs (A33). Under COI the
 * program is a Worker: the kernel-Worker route.
 * Reading: Node 24.16.0, dash 0.5.12, bash 5.3.9, git 2.53.0, the same line in a process group of
 * its own, SIGINT to the group when the hook's program printed UP (2027-01-01).
 */
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

const CTRL_C = '\x03';
const PARENT = `const { spawn } = require('node:child_process');
process.on('SIGINT', () => {});
const line = "trap 'echo trapped' INT; git commit -q -m second; echo st=$?";
const child = spawn('sh', ['-c', line], { stdio: 'inherit' });
child.on('exit', (code, signal) => console.log('sh', code, signal));`;
const REL = `#!/bin/sh\ntrap 'echo trapped' INT\ngit commit -q -m second\necho st=$?\n`;
const HOOK_PROGRAM = `process.on('SIGINT', () => { console.error('heard'); process.exit(0); });
setTimeout(() => process.exit(9), 5000); console.error('UP');`;

const HOOKS = [
  ['bash exec', '#!/bin/bash\nexec node h.cjs\n'],
  ['bash', '#!/bin/bash\nnode h.cjs\n'],
  ['sh exec', '#!/bin/sh\nexec node h.cjs\n'],
  ['node', `#!/usr/bin/env node\n${HOOK_PROGRAM}\n`],
] as const;
const LINES = [
  ["a program's sh", 'node parent.cjs', 'sh 0 null'],
  ['./rel.sh', './rel.sh; echo line=$?', 'line=0'],
] as const;

for (const [line, typed, last] of LINES)
  for (const [form, hook] of HOOKS)
    test(`Ctrl-C over ${line} trapping INT over git commit, a ${form} hook: nothing committed`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await gotoHarness(page);
      await bootOwner(page, {
        workspaceId: `a33-coi-${line.replace(/\W+/g, '-')}-${form.replace(' ', '-')}`,
        template: 'hidden-empty',
        persistence: 'ephemeral',
      });
      try {
        await writeOwnerFile(page, '/scratch/parent.cjs', PARENT);
        await writeOwnerFile(page, '/scratch/rel.sh', REL);
        await writeOwnerFile(page, '/scratch/h.cjs', HOOK_PROGRAM);
        const setup =
          'git init -q && git config user.name T && git config user.email t@example.invalid && echo 0 >a && git add a && git commit -qm first && echo 1 >a && git add a';
        expect((await execLine(page, setup)).exit).toBe(0);
        await writeOwnerFile(page, '/scratch/.git/hooks/pre-commit', hook);
        await execLine(page, 'chmod 755 .git/hooks/pre-commit rel.sh');
        const run = await execLineKeys(page, typed, [{ after: 'UP', key: CTRL_C }]);
        // The terminal echoes the key where the cursor is; Node colours a TTY's numbers.
        const said = run.out
          // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colours
          .replace(/\x1b\[[0-9;]*m/g, '')
          .replaceAll('\r', '')
          .replace('^C', '^C\n')
          .split('\n')
          .filter(Boolean)
          .sort();
        expect.soft(said).toEqual(['UP', '^C', 'heard', last, 'st=130', 'trapped'].sort());
        const log = await execLine(page, 'git log --format=%s');
        // The template's repository has a commit of its own below.
        expect(log.out.trim().split('\n')[0]).toBe('first');
      } finally {
        await closeOwner(page);
      }
    });
