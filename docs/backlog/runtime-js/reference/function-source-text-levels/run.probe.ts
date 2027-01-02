// Runs each job of F18_JOBS ({name: {file: text}}) as `node main.cjs` in its own dir of one owner, in Chromium;
// stdout to F18_DIR/<name>.txt. Copied to tests/browser-unit to run (README.md).
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

test('f18 review probe', async ({ page }) => {
  test.setTimeout(900_000);
  const jobs = JSON.parse(readFileSync(process.env.F18_JOBS as string, 'utf8')) as Record<
    string,
    Record<string, string>
  >;
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'f18-review',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    for (const [name, files] of Object.entries(jobs)) {
      for (const [path, contents] of Object.entries(files))
        await writeOwnerFile(page, `/scratch/${name}/${path}`, contents);
      const run = await execLine(page, `(cd ${name} && node main.cjs)`);
      writeFileSync(`${process.env.F18_DIR}/${name}.txt`, run.out.replaceAll('\r\n', '\n'));
      writeFileSync(`${process.env.F18_DIR}/${name}.exit`, String(run.exit));
    }
  } finally {
    await closeOwner(page);
  }
});
