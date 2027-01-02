/**
 * From the repository root, HOST=coi | no-coi:
 * HOST=coi npx playwright test -c docs/backlog/npm-client/reference/project-copy-stops-at-record/playwright.config.ts
 * `output.txt`: what four runs printed, Node's part (the same in each) once. GUARD names the guard in the
 * heading; for main's, `git checkout <main> -- ` its four files: `glue/package-mutation-executor.ts`,
 * `workers/{install-claim-fs,install-claim-guard,owner-vfs-authority}.ts` of `packages/workbench/src`.
 */
import { resolve } from 'node:path';
import browserUnit from '../../../../../playwright.browser-unit.config.ts';
import noCoi from '../../../../../playwright.no-coi.config.ts';

const base = process.env.HOST === 'no-coi' ? noCoi : browserUnit;
const servers = [base.webServer ?? []].flat();

export default {
  ...base,
  testDir: '.',
  testIgnore: [],
  globalSetup: undefined,
  reporter: 'line',
  projects: base.projects?.filter(({ name }) => name === 'chromium'),
  webServer: servers.map((server) => ({ ...server, cwd: resolve(server.cwd ?? '.') })),
};
