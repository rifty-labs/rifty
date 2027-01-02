import { expect, test } from '@playwright/test';
import {
  NODE_RUN_ANSWER,
  NODE_RUN_PORT,
  NODE_RUN_PROBE,
  NODE_RUN_SERVER,
} from '../fixtures/node-run-server.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

test('npm start through node --run serves, Ctrl+C ends it and frees the port; spawnSync hears its end', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-node-run-server',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, text] of Object.entries(NODE_RUN_SERVER))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const get = (path: string) =>
      page.evaluate(
        ([port, path]) =>
          fetch(`/preview/${port}${path}`, { cache: 'no-store' }).then((res) => res.text(), String),
        [NODE_RUN_PORT, path] as const,
      );
    const served = execLineKeys(page, 'npm start', [{ after: 'last request', key: '\x03' }]);
    await expect.poll(() => get('/a'), { timeout: 30_000 }).toBe(NODE_RUN_ANSWER);
    await get('/last');
    expect((await served).out).toContain('listening');
    expect((await execLine(page, NODE_RUN_PROBE)).out.trim()).toBe('ECONNREFUSED');
    expect((await execLine(page, 'pgrep -af "server.js"')).exit).toBe(1);

    await writeOwnerFile(
      page,
      '/scratch/sync.js',
      `const { status, stdout, stderr } = require('child_process').spawnSync(process.execPath, ['--run', 'nope']);
console.log(String(status), String(stdout), String(stderr).split('\\n')[0].replace(__dirname, ''));`,
    );
    expect((await execLine(page, 'node sync.js')).out.trim()).toBe(
      '1  Missing script: "nope" for /package.json',
    );
  } finally {
    await closeOwner(page);
  }
});
