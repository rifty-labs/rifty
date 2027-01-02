/**
 * From the repository root:
 * npx playwright test -c docs/backlog/npm-client/reference/refused-call-at-tree-drops-record/playwright.config.ts
 * `output.txt`: what it printed over the head and over main's guard (GUARD names it in the heading): `git
 * checkout <main> -- ` `glue/package-mutation-executor.ts`, `workers/{install-claim-guard,owner-vfs-authority}.ts`
 * of `packages/workbench/src`.
 */
import { resolve } from 'node:path';
import base from '../../../../../playwright.browser-unit.config.ts';

const servers = [base.webServer ?? []].flat();

export default {
  ...base,
  testDir: '.',
  testIgnore: [],
  globalSetup: undefined,
  reporter: 'line',
  webServer: servers.map((server) => ({ ...server, cwd: resolve(server.cwd ?? '.') })),
};
