import { test } from '@playwright/test';
import {
  checkRuns,
  commands,
  files,
  npmImageUrl,
  origin,
  serveImage,
} from '../fixtures/foreground-child.ts';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';

test('foreground-child inherits the terminal and c8 reports missing coverage', async ({ page }) => {
  await gotoHarness(page);
  await serveImage(page);
  await bootOwner(page, {
    workspaceId: 'foreground-child',
    template: 'hidden-empty',
    registryOrigin: origin,
    npmImageUrl,
  });
  try {
    for (const [name, contents] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, contents);
    checkRuns(
      await page.evaluate(
        async ({ url, commands }) => {
          const f = await import(/* @vite-ignore */ url);
          const terminal = f.currentProject().terminals.open();
          const results = [];
          for (const command of commands) {
            let stdout = '';
            let stderr = '';
            const detach = terminal.attach((chunk: string, stream: string) => {
              if (stream === 'stderr') stderr += chunk;
              else stdout += chunk;
            });
            const run = terminal.run(command);
            const { code } = await run.exited;
            await run.close();
            detach();
            results.push({ code, stdout, stderr });
          }
          await terminal.close();
          return results;
        },
        { url: sealedWorkbenchFixtureUrl, commands },
      ),
    );
  } finally {
    await closeOwner(page);
  }
});
