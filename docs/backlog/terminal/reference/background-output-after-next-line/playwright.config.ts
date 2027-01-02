/**
 * From the repository root, HOST=coi | no-coi (pick free ports: RIFTY_PLAYGROUND_PORT; no-COI also
 * RIFTY_NO_COI_PORT, RIFTY_NO_COI_ORACLE_PORT, RIFTY_NO_COI_RESOURCE_PORT):
 * HOST=coi npx playwright test -c docs/backlog/terminal/reference/background-output-after-next-line/playwright.config.ts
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
