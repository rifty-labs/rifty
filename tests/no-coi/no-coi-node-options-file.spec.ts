import { OPTION_ASSETS, missingFiles, onNode, optionFiles } from '../fixtures/node-options-file.ts';
import { type Page, expect, test } from './fixtures/test.ts';

/** `node-options.js` and `FileHandle` on the headerless host. */
const root = process.cwd().replaceAll('\\', '/');

async function openSandbox(page: Page): Promise<string[]> {
  const requests: string[] = [];
  page.context().on('request', (request) => {
    const name = OPTION_ASSETS.exec(request.url())?.[1];
    if (name !== undefined) requests.push(name);
  });
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      Reflect.set(globalThis, 'optionsSandbox', sandbox);
      for (const [name, source] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${name}`, source);
    },
    { root, files: optionFiles },
  );
  return requests;
}

const run = (page: Page, command: string) =>
  page.evaluate(
    (command) =>
      Reflect.get(globalThis, 'optionsSandbox').project({ root: '/app' }).run(command).completion,
    command,
  );

test.afterEach(({ page }) =>
  page.evaluate(() => Reflect.get(globalThis, 'optionsSandbox')?.dispose()),
);

test('an option, --check and a FileHandle as on Node; a program without them reads neither file', async ({
  page,
  browserName,
}) => {
  const requests = await openSandbox(page);
  const same = async (...args: string[]) => {
    const got = await run(page, `node ${args.join(' ')}`);
    expect(got, `${args.join(' ')}: ${got.stderr}`).toMatchObject(await onNode(args));
  };
  await same('plain.mjs');
  expect(requests).toEqual([]);
  await same('handle.cjs');
  if (browserName === 'chromium') expect(new Set(requests)).toEqual(new Set(['node-members']));
  await same('--check', 'ok.js');
  if (browserName === 'chromium') expect(requests).toContain('node-options');
  await same('--check', 'broken.js');
  await same('flags.cjs');
  // Refused here as before (compat process.md): by its own name, not by a file's.
  const sync = await run(page, 'node sync.cjs');
  expect(sync).toMatchObject({ status: 'failed', exitCode: null });
  expect(sync.stderr).toContain('Not implemented: child_process.spawnSync');
});

test('files that do not come fail the call by name; the next program reads again', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'route() does not see worker requests on this engine');
  await page.context().route(OPTION_ASSETS, (route) => route.abort());
  await openSandbox(page);
  const missing = await run(page, 'node missing.cjs');
  expect(missing.exitCode).toBe(0);
  expect(missingFiles(missing.stdout)).toEqual([
    'node-options.js',
    'node-options.js',
    'node-members.js',
  ]);
  expect(missing.stdout.trimEnd().endsWith(' false')).toBe(true);
  const refused = await run(page, 'node --check ok.js');
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stderr).toContain('could not load node-options.js (http');
  await page.context().unroute(OPTION_ASSETS);
  for (const args of [['--check', 'ok.js'], ['handle.cjs']])
    expect(await run(page, `node ${args.join(' ')}`)).toMatchObject(await onNode(args));
});
