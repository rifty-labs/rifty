import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';
import {
  DUMP,
  LINE,
  STEPS,
  archive,
  createViteOracle,
} from './fixtures/npm-create-vite/scenario.ts';
import { npmRecordings } from './fixtures/npm-express/scenario.ts';

// The user scenario of ADR-0619's inherited terminal: `npm create vite@latest` typed
// in the Workbench terminal. npm (the image's) asks to install, then runs create-vite
// as a grandchild (`sh -c create-vite`) on the inherited terminal, whose clack prompts
// take arrows, text and Enter. Oracle: the same keys on Node 24.16.0's npm 11.21.3 under a
// PTY, against the same recorded registry answers; the scaffolded tree must be equal.

test('npm create vite@latest answers its prompts on the Workbench terminal and scaffolds as Node', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const responses = npmRecordings(archive);
  const oracle = await createViteOracle((req, res) => {
    const body = responses.get(`${req.method} ${req.url}`);
    if (body === undefined) res.writeHead(404).end();
    else res.end(body);
  });
  expect(oracle.status, oracle.out).toBe(0);

  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await page.context().route('**/npm-registry/**', (route) => {
    const req = route.request();
    const { pathname, search } = new URL(req.url());
    const body = responses.get(
      `${req.method()} ${pathname.slice('/npm-registry'.length)}${search}`,
    );
    return body ? route.fulfill({ body }) : route.fulfill({ status: 404 });
  });
  await bootOwner(page, {
    workspaceId: 'npm-create-vite',
    template: 'hidden-empty',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    await writeOwnerFile(page, '/scratch/dump.cjs', DUMP);
    const run = await execLineKeys(page, LINE, STEPS);
    expect(run.exit, run.out).toEqual({ code: 0, signal: null });
    const tree = await execLine(page, 'node dump.cjs demo');
    expect(tree).toEqual({ exit: 0, out: oracle.tree });
  } finally {
    await closeOwner(page);
  }
});
