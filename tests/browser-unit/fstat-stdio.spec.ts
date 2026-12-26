/** `fs.fstat` of fds 1 and 2 in the Workbench terminal, line by line against Node under `/bin/sh`. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { FSTAT_STDIO_FILES, fstatStdioLines } from '../fixtures/fstat-stdio/program.ts';
import { terminalLineSync } from '../fixtures/terminal-oracle.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, readOwnerFile } from './fixtures.ts';

const LINES = [
  ...fstatStdioLines('file'),
  // What the terminal alone has: fds left on it, and npm between the line and the program.
  'node probe.cjs r13',
  'node probe.cjs r14 f14 > f14',
  'node probe.cjs r15 g15 2> g15',
  'npm run probe --silent -- r16 f16 > f16',
  // What it wrote itself is in the size.
  `node -e "fs.writeSync(1,'abc');fs.writeFileSync('r17',''+fs.fstatSync(1).size)" > f17`,
  `node -e "console.log('abc');fs.writeFileSync('r18',''+fs.fstatSync(1).size)" > f18`,
  `node -e "fs.writeSync(2,'abc');fs.writeFileSync('r19',''+fs.fstatSync(2).size)" 2> f19`,
  `node -e "console.error('abc');fs.writeFileSync('r20',''+fs.fstatSync(2).size)" 2> f20`,
];
const PACKAGE = '{"name":"stdio-fd","private":true,"scripts":{"probe":"node probe.cjs"}}';

test('fs.fstat(1) and (2) are what the line connects them to', async ({ page }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), 'rifty-fstat-stdio-'));
  const expected: string[] = [];
  try {
    for (const [name, text] of Object.entries({ ...FSTAT_STDIO_FILES, 'package.json': PACKAGE }))
      writeFileSync(join(root, name), text);
    for (const [n, line] of LINES.entries()) {
      terminalLineSync(line, { cwd: root, env: { PATH: process.env.PATH, HOME: root } });
      expected.push(`${line}\n${readFileSync(join(root, `r${n}`), 'utf8')}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-fstat-stdio',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'stdio-fd',
      templateId: 'browser-unit:stdio-fd',
      files: {
        '/package.json': PACKAGE,
        ...Object.fromEntries(
          Object.entries(FSTAT_STDIO_FILES).map(([name, text]) => [`/${name}`, text]),
        ),
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/probe.cjs',
    },
  });
  try {
    const actual: string[] = [];
    for (const [n, line] of LINES.entries()) {
      const run = await execLine(page, line);
      const result = await readOwnerFile(page, `/scratch/r${n}`);
      actual.push(`${line}\n${result.ok ? result.text : `${run.exit} ${run.out} ${result.error}`}`);
    }
    expect(actual).toEqual(expected);
  } finally {
    await closeOwner(page);
  }
});
