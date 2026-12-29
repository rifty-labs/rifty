import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { childServerFiles } from '../no-coi/fixtures/child-server-programs.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

const files: Readonly<Record<string, string>> = {
  'clock.cjs': childServerFiles['clock.cjs'] as string,
  'server.js': childServerFiles['server.js'] as string,
  'builtins.cjs': readFileSync(
    new URL('../fixtures/replaced-clock-builtins.cjs', import.meta.url),
    'utf8',
  ),
};

/** Live Node beside it: the same files, the same line. */
function onNode(program: string, ...args: string[]): string {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-replaced-clock-'));
  try {
    for (const [name, body] of Object.entries(files)) writeFileSync(join(cwd, name), body);
    return execFileSync(process.execPath, [program, ...args], {
      cwd,
      // Not Playwright's `FORCE_COLOR`.
      env: { PATH: process.env.PATH },
      timeout: 30_000,
      encoding: 'utf8',
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const LINES = [['clock.cjs'], ['builtins.cjs', 'timers'], ['builtins.cjs', 'all']] as const;

test('a program with a fake clock runs as in Node: a server of another process, the builtins', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'http-replaced-clock',
    registryUrl: '/npm-registry',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    // The template's own says `"type": "module"`.
    await writeOwnerFile(page, '/scratch/package.json', '{}');
    for (const [name, body] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, body);
    for (const [program, ...args] of LINES) {
      const node = onNode(program, ...args);
      expect(node).not.toContain('NOTHING');
      const run = await execLine(page, ['node', program, ...args].join(' '));
      // A terminal here, a pipe there: `console.log(true)` is coloured on the first.
      expect(stripVTControlCharacters(run.out).replaceAll('\r\n', '\n')).toBe(node);
      expect(run.exit).toBe(0);
    }
  } finally {
    await closeOwner(page);
  }
});
