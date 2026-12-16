import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

const leaf = `require('node:fs').writeSync(1, Buffer.from(process.argv[2] ?? 'ff', 'hex'));`;

const parent = `
const r = require('node:child_process').spawnSync(process.execPath, ['leaf.js'], {stdio: 'inherit'});
process.exitCode = r.status ?? 1;`;

test('Workbench foreground redirects and pipes preserve Node stdout bytes', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-foreground-output',
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'foreground-output',
      templateId: 'browser-unit:foreground-output',
      files: {
        '/package.json': '{"name":"foreground-output","private":true}',
        '/leaf.js': leaf,
        '/parent.js': parent,
      },
      firstMaterialization: { kind: 'install' },
      entryPath: '/leaf.js',
    },
  });
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-foreground-output-'));
  try {
    writeFileSync(join(cwd, 'leaf.js'), leaf);
    writeFileSync(join(cwd, 'parent.js'), parent);
    for (const [entry, hex] of [
      ['leaf.js', 'ff'],
      ['leaf.js', 'efbbbf68690a'],
      ['parent.js', 'ff'],
    ] as const) {
      for (const [path, sink] of Object.entries({ result: '>', piped: '| cat >' })) {
        const args = `${entry}${hex === 'ff' ? '' : ` ${hex}`} ${sink} ${path}`;
        execFileSync('sh', ['-c', `"$0" ${args}`, process.execPath], { cwd });
        const expected = readFileSync(join(cwd, path));
        expect(expected.toString('hex')).toBe(hex);
        const run = await execLine(page, `node ${args}`);
        expect(run, args).toEqual({ exit: 0, out: '' });
        const bytes = await page.evaluate(
          async ({ url, path }) => {
            const fixture = await import(/* @vite-ignore */ url);
            const file = await fixture.currentProject().files.readFile(`/${path}`);
            return Array.from(file.bytes);
          },
          { url: sealedWorkbenchFixtureUrl, path },
        );
        expect.soft(bytes, args).toEqual([...expected]);
      }
    }
    const display = await execLine(page, 'node leaf.js efbbbf68690a');
    expect(display).toEqual({ exit: 0, out: '\uFEFFhi\n' });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    await closeOwner(page);
  }
});
