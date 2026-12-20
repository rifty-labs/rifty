import { expect, test } from '@playwright/test';
import { registryLock } from '../registry-locks/locks.ts';
import { bootOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/**
 * A package's extensionless bin in a `"type": "module"` scope is an ES module (Node 24
 * `run_main.js`), run from the Workbench terminal through `node_modules/.bin`. Expected bytes:
 * live Node v24.16.0 + npm 11 over the same lock (2026-12-20). Format table: parity
 * `modules/extensionless-file-format`, isolate `esm-files-rows.ts`.
 */
async function installed(page: import('@playwright/test').Page, scenario: string, pkg: string) {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: `bu-extensionless-${scenario}`,
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  await writeOwnerFile(page, '/scratch/package.json', pkg);
  // Lock mode (ADR-0586): the install replays the committed lock; live (nightly) resolves fresh.
  const lock = registryLock(scenario);
  if (lock !== undefined) await writeOwnerFile(page, '/scratch/package-lock.json', lock);
  const install = await execLine(page, 'npm install');
  expect(install.exit, install.out).toBe(0);
}

const manifest = (name: string, deps: string) =>
  `{\n  ${deps},\n  "name": "${name}",\n  "private": true,\n  "version": "1.0.0"\n}\n`;

test('less: bin/lessc (extensionless, static imports, "type": "module") compiles from the terminal', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await installed(
    page,
    'bu-less-4.9.1',
    manifest('less-bin', '"dependencies": { "less": "4.9.1" }'),
  );
  await writeOwnerFile(
    page,
    '/scratch/in.less',
    '@c: #336699;\n.a { color: @c; .b { width: (2px * 3); } }\n',
  );
  const run = await execLine(page, 'npx lessc in.less');
  expect(run.out).not.toContain('Failed to parse CJS source');
  expect(run).toEqual({ exit: 0, out: '.a {\n  color: #336699;\n}\n.a .b {\n  width: 6px;\n}\n' });
});

test('typescript 7: tsc names its missing native platform package (compat ceiling)', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await installed(
    page,
    'bu-typescript-7',
    manifest('ts7-bin', '"devDependencies": { "typescript": "7.1.2" }'),
  );
  const run = await execLine(page, 'npx tsc --version');
  // Node prints `Version 7.1.2` from `@typescript/typescript-<os>-<arch>`'s native binary; rifty's
  // platform (rifty/wasm32) has none: TypeScript's own error is the named gap (incompatible-packages.md).
  expect(run.exit, run.out).toBe(1);
  expect(run.out).toContain(
    'Error: Unable to resolve @typescript/typescript-rifty-wasm32. Either your platform is unsupported, or you are missing the package on disk.',
  );
  expect(run.out).not.toContain('Failed to parse CJS source');
  // No rifty error layered over TypeScript's own.
  expect(run.out).not.toMatch(/NotImplementedError|ModuleLoadError/);
});

test('typescript 6: the highest pure-JS tsc runs from the terminal', async ({ page }) => {
  test.setTimeout(240_000);
  await installed(
    page,
    'bu-typescript-6',
    manifest('ts6-bin', '"devDependencies": { "typescript": "6.0.3" }'),
  );
  expect(await execLine(page, 'npx tsc --version')).toEqual({ exit: 0, out: 'Version 6.0.3\n' });
});
