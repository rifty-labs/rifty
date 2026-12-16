import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// npm pack npm@11.21.3 (sha512-5Cf+jE+XctbhH/zjOOqXC+ity7eec/Tkk4Ql38tf6w+1htp2wYPHmE4c1R1Es3DY227Ac14+SLrlYJwkBicbTg==).
// Original paths/UTF-8 bytes of package.json, LICENSE, lib/utils/{display,format,explain-dep,explain-eresolve}.js
// and bundled node_modules/{@npmcli/redact,chalk,proc-log,supports-color} including licenses.
const files: Record<string, string> = JSON.parse(
  gunzipSync(
    readFileSync(new URL('./fixtures/npm-display-11.21.3.json.gz', import.meta.url)),
  ).toString(),
);

// Ending a prompt renders immediately. Each subsequent write redraws and refreshes the same spinner.
const source = `
const Display = require('./lib/utils/display.js');
const { input, output } = require('proc-log');
if (!process.stderr.isTTY) throw Error('expected terminal');
const display = new Display(process);
display.load({ loglevel: 'notice', progress: true, unicode: true }).then(() => {
  input.start();
  input.end();
  output.standard('first');
  output.standard('second');
  display.off();
  console.log('display closed');
});
`;

test('npm 11.21.3 resumes and redraws progress on a Workbench TTY', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-npm-display',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const [path, content] of Object.entries(files)) {
      await writeOwnerFile(page, `/scratch/display/${path}`, content);
    }
    await writeOwnerFile(page, '/scratch/display/main.cjs', source);
    const { exit, out } = await execLine(page, 'node display/main.cjs');
    expect(exit, out).toBe(0);
    expect(out).toMatch(/⠙.*first.*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏].*second.*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏].*display closed/su);
  } finally {
    await closeOwner(page);
  }
});
