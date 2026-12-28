/**
 * A program or a typed line takes away `node_modules` that rifty's npm installed, then `npm install`
 * again: as on Node 24.16.0 over npm 11.21.3's tree (`fixtures/npm-tree-removal.ts`).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { execLine } from './fixtures.ts';
import { withRegistry } from './fixtures/npm-express/oracle.ts';
import { setup } from './fixtures/npm-express/scenario.ts';
import { inWorkbench } from './fixtures/npm-express/workbench.ts';
import {
  ALL_WAYS,
  CLEAN,
  LINES,
  RECORD,
  type Step,
  compared,
  registry,
  stepOf,
} from './fixtures/npm-tree-removal.ts';

const WAYS = process.env.WAYS ? process.env.WAYS.split(',') : ALL_WAYS;
const typed = (way: string) => (LINES as Record<string, string>)[way];

test('node_modules taken away by a program or a typed line, then npm install', async ({ page }) => {
  test.setTimeout(600_000);
  await withRegistry(registry, async (dir, origin, node) => {
    writeFileSync(join(dir, 'clean.cjs'), CLEAN);
    const native: Record<string, Step[]> = {};
    for (const way of WAYS) {
      const phase = (p: string) =>
        node(['../clean.cjs', '../package/bin/npm-cli.js', 'npm', way, p]).then((r) =>
          stepOf(r.stdout),
        );
      const steps = [await phase('setup')];
      const line = typed(way);
      if (line) {
        const exit = Number(
          execFileSync('/bin/sh', ['-c', `${line}; echo $?`], { cwd: join(dir, 'app', way) }),
        );
        steps.push({ ...(await phase('look')), code: exit });
      } else steps.push(await phase(way));
      steps.push(await phase('install'));
      native[way] = steps;
    }
    const input = await setup(page, dir);
    input.unpack += `fs.writeFileSync('clean.cjs',${JSON.stringify(CLEAN)});\n`;
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    const rifty = await inWorkbench(page, input, async (run) => {
      const got: Record<string, Step[]> = {};
      for (const way of WAYS) {
        const phase = (p: string) =>
          run(`../clean.cjs /tmp/npm/bin/npm-cli.js rifty ${way} ${p}`).then((r) =>
            stepOf(r.stdout),
          );
        const steps = [await phase('setup')];
        const line = typed(way);
        if (line) {
          const done = await execLine(page, `cd app/${way} && ${line}; echo "exit=$?"; cd ../..`);
          const exit = Number(/exit=(\d+)/.exec(done.out)?.[1]);
          steps.push({ ...(await phase('look')), code: exit });
        } else steps.push(await phase(way));
        steps.push(await phase('install'));
        got[way] = steps;
      }
      return got;
    });
    if (process.env.TREE_REMOVAL_OUT)
      writeFileSync(process.env.TREE_REMOVAL_OUT, JSON.stringify({ native, rifty }, null, 2));
    if (rifty.terminalStar)
      expect(rifty.terminalStar[1]!.tree[RECORD], 'declared: ADR-0307').toBe('file');
    const both = (side: Record<string, Step[]>) =>
      Object.fromEntries(Object.entries(side).map(([way, steps]) => [way, compared(way, steps)]));
    expect(both(rifty)).toEqual(both(native));
  });
});
