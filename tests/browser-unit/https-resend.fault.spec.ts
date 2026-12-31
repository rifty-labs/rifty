import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type Frame, type Page, expect, test } from '@playwright/test';
import { certificates } from '../fixtures/tls.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const fixture = (name: string) => new URL(`../fixtures/https-resend/${name}`, import.meta.url);
const SERVER = readFileSync(fixture('server.cjs'), 'utf8');
/** An expression: its statement's `;` off. */
const PAGE = readFileSync(fixture('page.js'), 'utf8').trim().replace(/;$/, '');
const SCENES = ['reused', 'fresh', 'pool'] as const;

const said = (frame: Frame, scene: string): Promise<string[]> =>
  frame.evaluate(`(${PAGE})(${JSON.stringify(scene)})`) as Promise<string[]>;

async function frameOf(page: Page, src: string): Promise<Frame> {
  const element = await page.evaluateHandle((src) => {
    const frame = document.createElement('iframe');
    frame.src = src;
    document.body.append(frame);
    return frame;
  }, src);
  const frame = await element.asElement()?.contentFrame();
  if (!frame) throw new Error(`no frame at ${src}`);
  await frame.locator('p').waitFor();
  return frame;
}

/** Node 24.16.0 serves it, Chromium asks it. */
async function onTheHost(browser: Browser, dir: string): Promise<Record<string, string[]>> {
  writeFileSync(join(dir, 'server.cjs'), SERVER);
  for (const [name, body] of Object.entries(certificates('agent1-key', 'agent1-cert')))
    writeFileSync(join(dir, name), body);
  const base = 41_000 + Math.floor(Math.random() * 8_000);
  const server: ChildProcess = spawn(process.execPath, [join(dir, 'server.cjs'), String(base)]);
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await once(server.stdout!, 'data');
    const out: Record<string, string[]> = {};
    for (const [i, scene] of SCENES.entries()) {
      const page = await context.newPage();
      out[scene] = await said(await frameOf(page, `https://localhost:${base + i}/`), scene);
    }
    return out;
  } finally {
    await context.close();
    server.kill();
  }
}

// #2201: Chromium sends a request again where a connection it had used before ends without a byte of
// the answer; never on a new connection, never past the answer's first byte. A page of the preview
// asks an `https.Server` of the project the same. Fault: the connection lost at each phase of one
// request (network, loss); outcome: the answer, or the failure Chromium has, never a hang or a body twice
// where Chromium sends it once.
test('a page request of an https server, its connection ended at each phase: as Chromium', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const dir = testInfo.outputPath('host');
  mkdirSync(dir, { recursive: true });
  const host = await onTheHost(browser, dir);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'https-resend',
    persistence: 'ephemeral',
    template: 'hidden-empty',
    registryUrl: '/npm-registry',
  });
  try {
    const files = { 'server.cjs': SERVER, ...certificates('agent1-key', 'agent1-cert') };
    for (const [path, body] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    await page.evaluate(
      async ({ url }) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        let told = '';
        await new Promise<void>((resolve, reject) => {
          terminal.attach((chunk: string) => {
            told += chunk;
            if (told.includes('listening')) resolve();
          });
          terminal.run('node server.cjs 3181').exited.then(() => reject(new Error(told)));
        });
      },
      { url: sealedWorkbenchFixtureUrl },
    );
    for (const [i, scene] of SCENES.entries()) {
      const rifty = await said(await frameOf(page, `/preview/${3181 + i}/`), scene);
      expect(rifty, `${scene}\nhost:\n${host[scene]?.join('\n')}`).toEqual(host[scene]);
    }
  } finally {
    await closeOwner(page);
  }
});
