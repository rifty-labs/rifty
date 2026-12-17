import { readFileSync, readdirSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { STEP_URL, serveSteps } from './zlib-scenario.ts';

/** Serve the workspace compiler and its matching standard library for the real TS worker. */
export async function serveWorkspaceTypeScript(page: Page) {
  const lib = 'node_modules/typescript/lib';
  const files = new Map([['package.json', readFileSync('node_modules/typescript/package.json')]]);
  for (const name of readdirSync(lib)) {
    if (name === 'typescript.js' || name.endsWith('.d.ts'))
      files.set(`lib/${name}`, readFileSync(`${lib}/${name}`));
  }
  await serveSteps(page, () => new Map([['ts', { files }]]));
  return `${STEP_URL}ts`;
}
