// Probe, not a lane test: the project of sass-alias-runtime-project.mjs in rifty — COI through the Workbench terminal,
// no-COI through createSandbox — with real tarballs (package code runs). Writes sass-alias-runtime-{coi,no-coi}.out here.
// npm's locks first: sass-alias-runtime-node.mjs. Run from the repo root, TMPDIR set; the no-COI lane's config serves
// both pages, so the spec is copied into its testDir for the run and removed after:
//   cp docs/backlog/npm-client/reference/sass-alias-runtime.spec.ts tests/no-coi/
//   RIFTY_REGISTRY=live npx playwright test --config playwright.no-coi.config.ts --project=chromium tests/no-coi/sass-alias-runtime.spec.ts
//   rm tests/no-coi/sass-alias-runtime.spec.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { expect, test } from './fixtures/test.ts';

const REFERENCE = join(process.cwd(), 'docs/backlog/npm-client/reference');
const { FILES, INSTALLS, LINES, block, manifest } = await import(
  join(REFERENCE, 'sass-alias-runtime-project.mjs')
);
const coiPort = process.env.RIFTY_NO_COI_ORACLE_PORT ?? '5412';
type Install = { version: string; install: string; npmLock: boolean };
type Run = { line: string; exit: number | null; stdout: string; stderr: string };
const npmLock = (version: string) =>
  readFileSync(join(REFERENCE, `sass-alias-runtime-npm-lock-${version}.fixture`), 'utf8');
const filesOf = ({ version, npmLock: withLock }: Install): Record<string, string> => ({
  'package.json': manifest(version),
  ...FILES,
  ...(withLock && { 'package-lock.json': npmLock(version) }),
});
const title = (mode: string, { version, install, npmLock: withLock }: Install) =>
  `${mode} sass-embedded@${version}, ${install}${withLock ? " on npm's lock" : ''}`;
/** The lock rifty leaves against npm's: the same, integrity and resolved aside. */
function sameAsNpm(version: string, lock: string | null): string {
  if (lock === null) return 'no lock';
  const entries = (text: string) =>
    Object.entries(JSON.parse(text).packages as Record<string, Record<string, unknown>>).map(
      ([path, { integrity, resolved, ...rest }]) => JSON.stringify([path, rest]),
    );
  return JSON.stringify(entries(lock).sort()) === JSON.stringify(entries(npmLock(version)).sort())
    ? "lock: npm's (integrity, resolved aside)"
    : "lock: not npm's";
}

test('no-COI', async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto('/no-coi-harness.html');
  const out: string[] = [];
  for (const install of INSTALLS as Install[]) {
    const result = await page.evaluate(
      async ({ root, files, command, lines }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
          const runs = [];
          for (const line of [command, ...lines]) {
            const { exitCode, stdout, stderr } = await project.run(line).completion;
            runs.push({ line, exit: exitCode, stdout, stderr });
          }
          const lock = await project.fs.readFile('package-lock.json', 'utf8').catch(() => null);
          return { isolated: crossOriginIsolated, runs, lock };
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd(), files: filesOf(install), command: install.install, lines: LINES },
    );
    expect(result.isolated).toBe(false);
    out.push(
      block(`${title('no-COI', install)}; ${sameAsNpm(install.version, result.lock)}`, result.runs),
    );
  }
  writeFileSync(join(REFERENCE, 'sass-alias-runtime-no-coi.out'), out.join('\n'));
});

test('COI', async ({ page }) => {
  test.setTimeout(900_000);
  await page.goto(`http://localhost:${coiPort}/unit-harness.html`);
  await expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  const out: string[] = [];
  for (const [index, install] of (INSTALLS as Install[]).entries()) {
    const files = filesOf(install);
    await bootOwner(page, {
      workspaceId: `sass-alias-runtime-${index}`,
      persistence: 'ephemeral',
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'sass-alias-runtime',
        templateId: 'browser-unit:sass-alias-runtime',
        files: Object.fromEntries(Object.entries(files).map(([file, text]) => [`/${file}`, text])),
        firstMaterialization: { kind: 'install' },
        entryPath: '/package.json',
      },
    });
    try {
      const runs: Run[] = [];
      // The terminal has one stream: all of it is under stdout.
      for (const line of [install.install, ...LINES]) {
        const { exit, out: text } = await execLine(page, line);
        runs.push({ line, exit, stdout: text, stderr: '' });
      }
      const lock = (await execLine(page, 'cat package-lock.json')).out;
      out.push(block(`${title('COI', install)}; ${sameAsNpm(install.version, lock)}`, runs));
    } finally {
      await closeOwner(page);
    }
  }
  writeFileSync(join(REFERENCE, 'sass-alias-runtime-coi.out'), out.join('\n'));
});
