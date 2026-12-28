/** The rows of `tests/browser-unit/npm-two-installers.spec.ts` in a no-COI SDK sandbox. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { setup } from '../browser-unit/fixtures/npm-express/scenario.ts';
import {
  type Outcomes,
  RECORD,
  STEPS,
  type Scenario,
  argsOf,
  expectAsOnNode,
  outcomesOf,
  registry,
} from '../browser-unit/fixtures/npm-two-installers.ts';
import { expect, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

async function bothSides(
  page: Page,
  names: readonly Scenario[],
  image: boolean,
): Promise<{ native: Partial<Outcomes>; rifty: Partial<Outcomes> }> {
  let out: { native: Partial<Outcomes>; rifty: Partial<Outcomes> } | undefined;
  await withRegistry(registry, async (dir, origin, node) => {
    writeFileSync(join(dir, 'steps.cjs'), STEPS);
    const printed = [];
    for (const [name, args] of argsOf('../package/bin/npm-cli.js', 'npm', names))
      printed.push([name, (await node(args.split(' '))).stdout] as const);
    const input = await setup(page, dir);
    input.unpack += `fs.writeFileSync('steps.cjs',${JSON.stringify(STEPS)});\n`;
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    if (image) {
      const body = buildNpmImage();
      await page.context().route('**/npm-image.bin', (route) => route.fulfill({ body }));
    }
    const ran = image
      ? argsOf('/usr/local/lib/node_modules/npm/bin/npm-cli.js', 'shell', names)
      : argsOf('/tmp/npm/bin/npm-cli.js', 'rifty', names);
    await page.goto('/no-coi-harness.html');
    const lines = await page.evaluate(
      async ({ root, origin, url, unpack, image, scenarios }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace: 'npm-two-installers', persistence: 'ephemeral' },
          toolchain: {
            registryOrigin: origin,
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            ...(image && { npmImageUrl: '/npm-image.bin' }),
          },
        });
        try {
          await s.fs.writeFile('/ss/unpack.cjs', unpack);
          await s.fs.writeFile(
            '/ss/npm.bin',
            new Uint8Array(await (await fetch(url)).arrayBuffer()),
          );
          const run = async (line: string, at = '/ss') => {
            const result = await s.project({ root: at }).run(line).completion;
            if (result.status !== 'exited' || result.exitCode !== 0)
              throw Error(JSON.stringify(result));
            return result.stdout as string;
          };
          await run('node unpack.cjs npm.bin /tmp/npm');
          const out: string[] = [];
          for (const args of scenarios) out.push(await run(`node ${args}`, '/ss/app'));
          return out;
        } finally {
          s.dispose();
        }
      },
      {
        root: process.cwd(),
        origin: input.origin,
        url: input.url,
        unpack: input.unpack,
        image,
        scenarios: ran.map(([, args]) => args),
      },
    );
    out = {
      native: outcomesOf(printed),
      rifty: outcomesOf(ran.map(([name], i) => [name, lines[i]!] as const)),
    };
  });
  return out!;
}

test('one node_modules, two installers in the SDK: each goes on as npm over its own tree', async ({
  page,
}) => {
  test.setTimeout(300_000);
  const { native, rifty } = await bothSides(
    page,
    [
      'npm over rifty',
      'npm install over rifty changes nothing',
      'npm ci over rifty',
      'rifty over npm',
    ],
    false,
  );
  // rifty's install writes its record; no-COI classifies no guest write (ADR-0307 keeps it), but
  // `npm ci` removes it (ADR-0261).
  expectAsOnNode(
    expect,
    rifty,
    native,
    (_name, line, before) => line.startsWith('rifty ') || (before && line !== 'npm ci'),
  );
  // The record itself, apart: trust is read from it (a Run after this: npm-tree-removal-reopen.spec.ts).
  expect(rifty['npm ci over rifty']![1]!.tree[RECORD], 'npm ci').toBeUndefined();
});

test('the npm of the image writes node_modules in the SDK as npm', async ({ page }) => {
  test.setTimeout(300_000);
  const { native, rifty } = await bothSides(page, ['npm alone'], true);
  // `npm` is the image's (replace): no rifty install runs.
  expectAsOnNode(expect, rifty, native, () => false);
});
