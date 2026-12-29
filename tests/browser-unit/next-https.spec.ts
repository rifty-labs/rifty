import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { certificates } from '../fixtures/tls.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

const PAGE = (title: string) => `'use client';
import { useEffect, useState } from 'react';
export default function Page() {
  const [n, setN] = useState(0);
  const [alive, setAlive] = useState(false);
  useEffect(() => setAlive(true), []);
  return (
    <main data-alive={alive}>
      <h1>${title}</h1>
      <button onClick={() => setN(n + 1)}>pressed {n}</button>
      <img src="/dot.svg" alt="dot" />
    </main>
  );
}
`;
const LAYOUT = `import './look.css';
export default function Layout({ children }) {
  return <html><body>{children}</body></html>;
}
`;
const DEV =
  'npx next dev --webpack -p 3177 --experimental-https --experimental-https-key agent1-key.pem --experimental-https-cert agent1-cert.pem';

// The text alone proves nothing: it comes in the HTML. Its page speaks first on the hot update socket.
test('Next with `--experimental-https`: script, style, picture and hot update in the preview', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'next-https',
    persistence: 'ephemeral',
    template: 'hidden-empty',
    registryUrl: '/npm-registry',
  });
  try {
    const files = {
      'package.json': readFileSync(
        new URL('../registry-locks/bu-next-image/package.json', import.meta.url),
        'utf8',
      ),
      ...registryLockFile('package-lock.json', 'bu-next-image'),
      ...certificates('agent1-key', 'agent1-cert'),
      'app/layout.js': LAYOUT,
      'app/look.css': 'h1 { color: rgb(1, 2, 3); }\n',
      'app/page.js': PAGE('first'),
      'public/dot.svg':
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><circle r="5"/></svg>\n',
    };
    for (const [path, body] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, body);
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    await page.evaluate(
      async ({ url, line }) => {
        const fixture = await import(/* @vite-ignore */ url);
        const terminal = fixture.currentProject().terminals.open();
        let said = '';
        const up = new Promise<void>((resolve, reject) => {
          terminal.attach((chunk: string) => {
            said += chunk;
            if (said.includes('Ready in')) resolve();
          });
          terminal.run(line).exited.then(() => reject(new Error(said)));
        });
        await up;
      },
      { url: sealedWorkbenchFixtureUrl, line: DEV },
    );
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = '/preview/3177/';
      document.body.append(frame);
    });
    const frame = page.frameLocator('iframe[src="/preview/3177/"]');
    const button = frame.locator('main button'); // Next draws one of its own.
    await expect(frame.locator('h1')).toHaveText('first', { timeout: 60_000 });
    await expect(frame.locator('h1')).toHaveCSS('color', 'rgb(1, 2, 3)');
    await expect
      .poll(() => frame.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBe(20);
    // Its script runs: until then a press is lost, in Node too.
    await expect(frame.locator('main')).toHaveAttribute('data-alive', 'true', { timeout: 30_000 });
    await button.click();
    await expect(button).toHaveText('pressed 1');
    await writeOwnerFile(page, '/scratch/app/page.js', PAGE('second'));
    await expect(frame.locator('h1')).toHaveText('second', { timeout: 30_000 });
    // The same page, not a new one.
    await expect(button).toHaveText('pressed 1');
  } finally {
    await closeOwner(page);
  }
});
