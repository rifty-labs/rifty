// COI Workbench, Chromium: copy to tests/browser-unit/zz-probe.spec.ts, then from the repo root
// `PROBE_OUT=<file> npx playwright test --config playwright.browser-unit.config.ts <that file> --repeat-each=20 --workers=1`.
// server.cjs on the host at 127.0.0.1; the programs in the Workbench's terminal reach it as `outside.localhost`.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runNodeOracle, runOwnerCommand } from './fixtures/message-port-ref-cases.ts';

const REF = resolve(
  import.meta.dirname,
  '../../docs/backlog/net/reference/outside-upgrade-close-no-end',
);
test('probe ref', async ({ page, browser }) => {
  test.setTimeout(300_000);
  const server = spawn(process.execPath, [join(REF, 'server.cjs'), '127.0.0.1']);
  const url = await new Promise<string>((r) =>
    server.stdout?.once('data', (d) => r(String(d).trim())),
  );
  const port = new URL(url).port;
  const out: string[] = [`chromium ${browser.version()} node ${process.version}`];
  const client = readFileSync(join(REF, 'client.cjs'), 'utf8');
  const wsDir = dirname(createRequire(import.meta.url).resolve('ws/package.json'));
  try {
    for (const path of ['end', 'destroy', 'late']) {
      const to = JSON.stringify(`http://127.0.0.1:${port}/${path}`);
      const o = await runNodeOracle(client.replace('process.argv[2]', to));
      out.push(`node client.cjs /${path}: ${JSON.stringify(o.stdout)} code=${o.code}`);
    }
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'bu-probe-ref',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      const install = await execLine(page, 'npm install');
      expect(install.exit, install.out).toBe(0);
      for (const f of [
        'package.json',
        'index.js',
        ...readdirSync(join(wsDir, 'lib')).map((f) => `lib/${f}`),
      ])
        await writeOwnerFile(
          page,
          `/scratch/node_modules/ws/${f}`,
          readFileSync(join(wsDir, f), 'utf8'),
        );
      for (const f of ['client.cjs', 'ws-client.cjs'])
        await writeOwnerFile(page, `/scratch/${f}`, readFileSync(join(REF, f), 'utf8'));
      for (const [file, scheme] of [
        ['client.cjs', 'http'],
        ['ws-client.cjs', 'ws'],
      ])
        for (const path of file === 'client.cjs'
          ? ['end', 'destroy', 'late']
          : ['end', 'destroy']) {
          const t = Date.now();
          const run = await runOwnerCommand(
            page,
            `node ${file} ${scheme}://outside.localhost:${port}/${path}`,
            15_000,
          );
          const lines = run.out
            .replaceAll('\r', '')
            .split('\n')
            .filter((l) => /^[RW]\|/.test(l));
          out.push(
            `chromium ${file} /${path}: ${JSON.stringify(lines.join('\n'))} exit=${run.exit} timedOut=${run.timedOut} ms=${Date.now() - t}`,
          );
        }
    } finally {
      await closeOwner(page);
    }
  } finally {
    appendFileSync(process.env.PROBE_OUT ?? 'probe-out.txt', `--- run\n${out.join('\n')}\n`);
    server.kill();
  }
});
