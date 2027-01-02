/**
 * From the repository root, HOST=coi | no-coi | app (the Playground, `quick-fix`; pick free ports: RIFTY_PLAYGROUND_PORT; no-COI also
 * RIFTY_NO_COI_PORT, RIFTY_NO_COI_ORACLE_PORT, RIFTY_NO_COI_RESOURCE_PORT):
 * HOST=coi npx playwright test -c docs/backlog/terminal/reference/background-output-kept/playwright.config.ts
 */
import { resolve } from 'node:path';
import browserUnit from '../../../../../playwright.browser-unit.config.ts';
import app from '../../../../../playwright.config.ts';
import noCoi from '../../../../../playwright.no-coi.config.ts';

const base = { app, 'no-coi': noCoi }[process.env.HOST ?? ''] ?? browserUnit;
const servers = [base.webServer ?? []].flat();

export default {
  ...base,
  testDir: '.',
  testIgnore: [],
  globalSetup: undefined,
  reporter: 'line',
  projects: base.projects?.filter(({ name }) => /^chromium(-light)?$/.test(name ?? '')),
  webServer: servers.map((server) => ({ ...server, cwd: resolve(server.cwd ?? '.') })),
};
