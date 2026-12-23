import { type Frame, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

// `projects.vite()` with no Vite config and no named version runs stock Vite: rifty adds no config,
// so CommonJS dependencies are pre-bundled and HMR is on (ADR-0592 correction 2026-12-23).

const FILES = {
  '/index.html':
    '<!doctype html><div id="root"></div><script type="module" src="/src/main.jsx"></script>',
  '/src/main.jsx': `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './live.js';
createRoot(document.getElementById('root')).render(<App />);
`,
  '/src/App.jsx': `import React, { useState } from 'react';
import { note } from './note.js';
export default function App() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{note} {count}</button>;
}
`,
  '/src/note.js': "export const note = 'clicked';\n",
  '/src/live.js': `export const value = 'live-1';
document.title = value;
if (import.meta.hot) import.meta.hot.accept((next) => { document.title = next.value + '-hot'; });
`,
};

test('a React project without a Vite config renders in the preview, and HMR updates it', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  await gotoHarness(page);
  await page.evaluate(
    async (files) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects } = await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: {
          workers: assets.workers,
          serviceWorker: { url: '/sw.js', scope: '/' },
          wasm: assets.wasm,
          previewProbeTimeoutMs: 60_000,
        },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });
      const project = await workbench.openProject(
        projects.vite({
          id: 'react-without-config',
          files,
          dependencies: { react: '19.2.0', 'react-dom': '19.2.0' },
        }),
      );
      const run = project.run();
      const { url } = await run.ready;
      const frame = document.createElement('iframe');
      frame.id = 'preview';
      frame.src = url;
      document.body.append(frame);
      Object.assign(globalThis, { reactProject: project, reactWorkbench: workbench });
    },
    {
      ...FILES,
      ...registryLockFile('/package-lock.json', 'bu-vite8-react'),
    },
  );
  const preview = page.frameLocator('#preview');
  const button = preview.locator('button');
  await expect(button).toHaveText('clicked 0', { timeout: 60_000 });
  await button.click();
  await expect(button).toHaveText('clicked 1');

  await page.evaluate(async () => {
    const { reactProject } = globalThis as unknown as {
      reactProject: {
        files: {
          readFile(path: string): Promise<{ bytes: Uint8Array; version: string }>;
          writeFile(
            path: string,
            data: Uint8Array,
            options: { expectedVersion: string },
          ): Promise<unknown>;
        };
      };
    };
    const { bytes, version } = await reactProject.files.readFile('/src/live.js');
    const text = new TextDecoder().decode(bytes).replace('live-1', 'live-2');
    await reactProject.files.writeFile('/src/live.js', new TextEncoder().encode(text), {
      expectedVersion: version,
    });
  });
  const frame = page.frames().find((candidate) => candidate.url().includes('/preview/')) as Frame;
  await expect.poll(() => frame.title(), { timeout: 30_000 }).toBe('live-2-hot');
  // The state survives: a hot update, not a reload.
  await expect(button).toHaveText('clicked 1');
  expect(pageErrors).toEqual([]);
  await page.evaluate(() =>
    (
      globalThis as unknown as { reactWorkbench: { close(): Promise<void> } }
    ).reactWorkbench.close(),
  );
});
