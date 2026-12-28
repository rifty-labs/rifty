/**
 * One `node_modules`, whoever wrote it: rifty's npm and npm 11.21.3 run from its own files (no npm
 * image: `npm` is rifty's), each going on over what the other wrote; the npm of the image alone; its
 * tree reopened in fallback, where rifty's npm installs.
 * Oracle: Node 24.16.0 + npm 11.21.3 taking the same steps (`fixtures/npm-two-installers.ts`).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { withRegistry } from './fixtures/npm-express/oracle.ts';
import { setup } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';
import {
  type Outcomes,
  RECORD,
  STEPS,
  type Scenario,
  argsOf,
  expectAsOnNode,
  outcomesOf,
  registry,
} from './fixtures/npm-two-installers.ts';

const NPM_CLI = '/usr/local/lib/node_modules/npm/bin/npm-cli.js';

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
      await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body }));
    }
    const rifty = await inWorkbench(
      page,
      { ...input, ...(image && { npmImageUrl: '/assets/npm.bin' }) },
      async (run) => {
        const got = [];
        const [cli, own] = image
          ? [NPM_CLI, 'shell' as const]
          : ['/tmp/npm/bin/npm-cli.js', 'rifty' as const];
        for (const [name, args] of argsOf(cli, own, names))
          got.push([name, (await run(args)).stdout] as const);
        return outcomesOf(got);
      },
    );
    out = { native: outcomesOf(printed), rifty };
  });
  return out!;
}

/**
 * rifty's install writes its record. npm's reify starts with `mkdir -p` of the project
 * (arborist reify.js), an ancestor of node_modules: the guest's write classified as the tree's
 * (package-mutation-executor.ts) revokes the record; one that also edits package.json leaves it
 * demoted (no packages, no lockfile digest). Reads keep it. `npm ci` removes it (ADR-0261).
 */
const recordInCoi = (_name: Scenario, line: string, before: boolean): boolean =>
  line.startsWith('rifty ') ||
  (/^npm (install|rm|ci)\b/.test(line) ? /^npm (install|rm) \S/.test(line) : before);

test('one node_modules, two installers: each goes on as npm over its own tree', async ({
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
  expectAsOnNode(expect, rifty, native, recordInCoi);
  // The record itself, apart: trust is read from it (a Run after this: npm-tree-removal-reopen.spec.ts).
  expect(rifty['npm ci over rifty']![1]!.tree[RECORD], 'npm ci').toBeUndefined();
});

test('the npm of the image writes node_modules as npm', async ({ page }) => {
  test.setTimeout(300_000);
  const { native, rifty } = await bothSides(page, ['npm alone'], true);
  // `npm` is the image's (replace): no rifty install runs.
  expectAsOnNode(expect, rifty, native, () => false);
});

test("npm of the image wrote the tree; reopened in fallback, rifty's npm goes on over it", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const name = 'rifty over npm, reopened';
  let native: Partial<Outcomes> = {};
  let rifty: Partial<Outcomes> = {};
  await withRegistry(registry, async (dir, origin, node) => {
    writeFileSync(join(dir, 'steps.cjs'), STEPS);
    const [[, all]] = argsOf('../package/bin/npm-cli.js', 'npm', [name]);
    native = outcomesOf([[name, (await node(all!.split(' '))).stdout]]);
    const input = await setup(page, dir);
    input.unpack += `fs.writeFileSync('steps.cjs',${JSON.stringify(STEPS)});\n`;
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    const body = buildNpmImage();
    await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body }));
    const durable = {
      ...input,
      npmImageUrl: '/assets/npm.bin',
      persistence: 'required',
      namespace: 'npm-two-installers',
    } as const;
    const [[, first]] = argsOf(NPM_CLI, 'shell', [name], 0, 1);
    const [[, rest]] = argsOf(NPM_CLI, 'shell', [name], 1);
    const [[, none]] = argsOf(NPM_CLI, 'shell', [name], 0, 0);
    const printed = [
      [name, await inWorkbench(page, durable, async (run) => (await run(first!)).stdout)],
      [
        name,
        await inWorkbench(page, { ...durable, npmImageMode: 'fallback' }, async (run) => {
          // Reopened, not made again: npm's whole tree is there, links and modes too.
          const kept = (await run(none!.trimEnd())).stdout;
          expect(JSON.parse(kept.replace(/^tree /, ''))).toEqual(native[name]![0]!.tree);
          return (await run(rest!)).stdout;
        }),
      ],
    ] as const;
    rifty = outcomesOf(printed);
  });
  // rifty's install writes its record over the tree npm of the image wrote.
  expectAsOnNode(
    expect,
    rifty,
    native,
    (_name, line, before) => line.startsWith('rifty ') || before,
  );
});
