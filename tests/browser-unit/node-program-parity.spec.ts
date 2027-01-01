import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import relaunch from '../../tools/node-parity-runner/cases/child_process/relaunch-argv0.case.ts';
import starConflict from '../../tools/node-parity-runner/cases/modules/esm-star-conflict-order.case.ts';
import minified from '../../tools/node-parity-runner/cases/modules/minified-esm-forms.case.ts';
import compileEsm from '../../tools/node-parity-runner/cases/modules/module-compile-esm.case.ts';
import runMain from '../../tools/node-parity-runner/cases/modules/module-run-main.case.ts';
import extensionless from '../../tools/node-parity-runner/cases/modules/require-extensions-extensionless.case.ts';
import requireResolve from '../../tools/node-parity-runner/cases/modules/require-resolve-builtin.case.ts';
import resolvePaths from '../../tools/node-parity-runner/cases/modules/require-resolve-paths.case.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/** Parity programs typed in the COI Workbench terminal (piped: no colours), against the same files under live Node. */
const PROGRAMS = {
  relaunch: { entry: 'relaunch.cjs', case: relaunch, root: 'project/' },
  minified: { entry: 'minified.mjs', case: minified, root: '' },
  'require-resolve': { entry: 'resolve.cjs', case: requireResolve, root: '' },
  'resolve-paths': { entry: 'paths.cjs', case: resolvePaths, root: '' },
  'run-main': { entry: 'run-main.cjs', case: runMain, root: 'project/' },
  extensionless: { entry: 'extensionless.cjs', case: extensionless, root: '' },
  'compile-esm': { entry: 'compile.cjs', case: compileEsm, root: '' },
  // 5664 files: the program writes them, one terminal write instead of thousands.
  'star-conflict': { entry: 'star-conflict.mjs', case: starConflict, root: '', writes: true },
} as const;

type Program = (typeof PROGRAMS)[keyof typeof PROGRAMS];

const filesOf = (program: Program) => {
  const { entry, case: parity, root } = program;
  const files: Record<string, string> = 'setup' in parity ? parity.setup.files : {};
  if ('writes' in program) {
    const write = `import { mkdirSync as __mkdir, writeFileSync as __write } from 'node:fs';
for (const [path, text] of Object.entries(${JSON.stringify(files)})) {
  __mkdir(new URL('.', new URL(path, import.meta.url)), { recursive: true });
  __write(new URL(path, import.meta.url), text);
}
`;
    return { [entry]: write + parity.code };
  }
  return {
    ...Object.fromEntries(
      Object.entries(files).map(([path, body]) => [path.slice(root.length), body]),
    ),
    [entry]: parity.code,
  };
};

function liveNode(files: Record<string, string>, entry: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-program-'));
  try {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    // Playwright's own FORCE_COLOR would colour it.
    const env = { PATH: process.env.PATH };
    return execFileSync(process.execPath, [entry], { cwd: dir, env, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('programs typed in the terminal print what Node prints', async ({ page }) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'node-program-parity',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [name, program] of Object.entries(PROGRAMS)) {
      const files = filesOf(program);
      for (const [path, body] of Object.entries(files)) {
        await writeOwnerFile(page, `/scratch/${path}`, body);
      }
      const run = await execLine(page, `node ${program.entry} | cat`);
      expect
        .soft([run.exit, run.out.replaceAll('\r\n', '\n')], name)
        .toEqual([0, liveNode(files, program.entry)]);
    }
  } finally {
    await closeOwner(page);
  }
});
