import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { sourceMapFiles } from '../../tools/node-parity-runner/cases/modules/source-map-files.ts';
import { sourceMapApp, sourceMapAppLines } from '../fixtures/source-map-app.ts';
import { inNodeProject, native } from '../fixtures/typescript-programs.ts';
import { registryLock } from '../registry-locks/locks.ts';
import {
  bootShell,
  openShellTerminal,
  runTerminalLineSettled,
  terminalBuffer,
  terminalHistoryExitCode,
} from './helpers/playground.ts';
import { seedRegistryScenario } from './helpers/registry-lock.ts';
import { seedFiles } from './helpers/seed-files.ts';

/** `--enable-source-maps` in the Workbench terminal beside real Node (ADR-0670). */
const LOCK = fileURLToPath(new URL('../registry-locks/e2e-source-maps', import.meta.url));
const SERVE = 'npm run start:prod';
const BUNDLE = 'NODE_OPTIONS=--enable-source-maps node bundle.cjs';
const BUNDLED = "require('./mapped/line/main.cjs').start('bundled');\n";
const dense = (text: string) => text.replaceAll(/\s+/gu, '');

test('a built Nest server and a one-line esbuild bundle log their TypeScript lines, as Node', async ({
  page,
  baseURL,
  browserName,
}, testInfo) => {
  test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
  test.setTimeout(300_000);
  const files = {
    'package.json': readFileSync(join(LOCK, 'package.json'), 'utf8'),
    'bundle.cjs': BUNDLED,
    ...sourceMapApp,
    ...sourceMapFiles,
  };
  const node = { serve: [] as string[], bundle: '' };
  inNodeProject(files, (dir) => {
    const locked = registryLock('e2e-source-maps') !== undefined;
    if (locked) cpSync(LOCK, dir, { recursive: true });
    const flags = ['--ignore-scripts', '--no-audit', '--no-fund'];
    const registry = locked ? ['--registry', `${baseURL}/npm-registry/`] : [];
    const npm = native(dir, ['npm', locked ? 'ci' : 'install', ...flags, ...registry]);
    expect(npm.status, npm.stderr).toBe(0);
    const { status, stdout, stderr } = native(dir, ['sh', '-c', `${SERVE} 2>&1`]);
    expect(status, stderr).toBe(0);
    node.serve = sourceMapAppLines(stdout);
    node.bundle = native(dir, ['sh', '-c', BUNDLE]).stdout;
  });
  expect(node.serve).toEqual([
    'TypeError: no order 7',
    'at AppService.find (src/app.service.ts:10:11)',
    'at AppController.find (src/app.controller.ts:10:28)',
    'answered 500 {"statusCode":500,"message":"Internal server error"}',
  ]);
  expect(node.bundle).toContain('.fail (<R>/src/service.ts:12:11)');

  const requests: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().endsWith('/node-source-map.js')) requests.push(request.url());
  });
  await bootShell(page);
  await openShellTerminal(page);
  await seedFiles(page, testInfo, files);
  await seedRegistryScenario(page, 'e2e-source-maps');
  await runTerminalLineSettled(page, 'npm install', 180_000);
  const shown = async (line: string) => {
    await runTerminalLineSettled(page, line, 120_000);
    const buffer = await terminalBuffer(page);
    expect(await terminalHistoryExitCode(page, line), buffer).toBe(0);
    return buffer.slice(buffer.lastIndexOf(`> ${line}`) + line.length + 2);
  };
  expect(requests).toEqual([]);
  const served = dense(await shown(SERVE)).replaceAll(/\/[^()]*?\/(?=src\/app\.)/gu, '');
  for (const line of node.serve) expect.soft(served, line).toContain(dense(line));
  // The program whose stack has a map reads the file, not npm.
  expect(requests).toHaveLength(1);
  expect(dense(await shown(BUNDLE))).toContain(dense(node.bundle));
  expect(requests).toHaveLength(2);
});
