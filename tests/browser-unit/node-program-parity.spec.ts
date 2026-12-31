import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import relaunch from '../../tools/node-parity-runner/cases/child_process/relaunch-argv0.case.ts';
import turnsDepth from '../../tools/node-parity-runner/cases/modules/import-turns-depth.case.ts';
import pluginOrder from '../../tools/node-parity-runner/cases/modules/main-hook-plugin-order.case.ts';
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
} as const;

/** The order of promise jobs and tasks: the browser's queues, not the Node host's. */
const TURNS = {
  'plugin-order': { entry: 'plugin-order.cjs', case: pluginOrder, root: 'project/' },
  'turns-depth': { entry: 'turns-depth.cjs', case: turnsDepth, root: 'project/' },
} as const;

type Program = (typeof PROGRAMS)[keyof typeof PROGRAMS] | (typeof TURNS)[keyof typeof TURNS];

const filesOf = ({ entry, case: parity, root }: Program) => {
  const files: Record<string, string> = 'setup' in parity ? parity.setup.files : {};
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

async function typedPrograms(
  page: Page,
  workspaceId: string,
  programs: Readonly<Record<string, Program>>,
): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId, template: 'hidden-empty', persistence: 'ephemeral' });
  try {
    for (const [name, program] of Object.entries(programs)) {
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
}

test('programs typed in the terminal print what Node prints', async ({ page }) => {
  test.setTimeout(120_000);
  await typedPrograms(page, 'node-program-parity', PROGRAMS);
});

test('an import() a preload starts runs in the turn Node runs it', async ({ page }) => {
  test.setTimeout(120_000);
  await typedPrograms(page, 'node-program-turns', TURNS);
});
