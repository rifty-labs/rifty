/** Packages that name the calling module, and pino's transports, run in the Workbench terminal (ADR-0638). */
import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { CALLSITES_OUTPUT, LOG_RUNS, callsitesFiles } from '../fixtures/callsites.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness } from './fixtures.ts';

test('callers are found by file name; pino and Fastify log through a transport', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-callsites',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'callsites',
      templateId: 'browser-unit:callsites',
      files: {
        '/package.json': readFileSync(
          new URL('../registry-locks/bu-callsites/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'bu-callsites'),
        ...Object.fromEntries(
          Object.entries(callsitesFiles).map(([name, text]) => [`/${name}`, text]),
        ),
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/main.js',
    },
  });
  try {
    const run = async (line: string) => {
      const { exit, out } = await execLine(page, line);
      const text = stripVTControlCharacters(out);
      expect(exit, `${line}\n${text}`).toBe(0);
      return text;
    };
    await run('npm install');
    expect(await run('node main.js')).toBe(CALLSITES_OUTPUT);
    for (const [line, texts] of LOG_RUNS) {
      const out = await run(line);
      for (const text of texts) expect(out, line).toContain(text);
    }
  } finally {
    await closeOwner(page);
  }
});
