/** `tests/browser-unit/npm-tree-removal.spec.ts`'s rows in a no-COI SDK sandbox. */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';
import {
  ALL_WAYS,
  CLEAN,
  LINES,
  RECORD,
  type Step,
  compared,
  registry,
  stepOf,
} from '../browser-unit/fixtures/npm-tree-removal.ts';
import { expect, test } from './fixtures/test.ts';

const WAYS = process.env.WAYS ? process.env.WAYS.split(',') : ALL_WAYS;
const typed = (way: string) => (LINES as Record<string, string>)[way];

test('node_modules taken away in the SDK by a program or a typed line, then npm install', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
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
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    await page.goto('/no-coi-harness.html');
    const printed = await page.evaluate(
      async ({ root, origin, clean, ways, lines }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace: 'npm-tree-removal', persistence: 'ephemeral' },
          toolchain: {
            registryOrigin: origin,
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await s.fs.writeFile('/ss/clean.cjs', clean);
          await s.fs.mkdir('/ss/app', { recursive: true });
          const run = async (line: string, at = '/ss/app') => {
            const result = await s.project({ root: at }).run(line).completion;
            return result as { exitCode: number; stdout: string; stderr: string };
          };
          const out: Record<string, (string | number)[]> = {};
          for (const way of ways) {
            const phase = async (p: string) =>
              (await run(`node ../clean.cjs - rifty ${way} ${p}`)).stdout;
            const got: (string | number)[] = [await phase('setup')];
            const line = (lines as Record<string, string>)[way];
            if (line) {
              got.push((await run(line, `/ss/app/${way}`)).exitCode);
              got.push(await phase('look'));
            } else got.push(await phase(way));
            got.push(await phase('install'));
            out[way] = got;
          }
          return out;
        } finally {
          s.dispose();
        }
      },
      {
        root: process.cwd(),
        origin: new URL(registryUpstream({})).origin,
        clean: CLEAN,
        ways: WAYS,
        lines: LINES,
      },
    );
    const rifty: Record<string, Step[]> = {};
    for (const [way, got] of Object.entries(printed)) {
      if (typed(way)) {
        const [set, exit, look, again] = got as [string, number, string, string];
        rifty[way] = [stepOf(set), { ...stepOf(look), code: exit }, stepOf(again)];
      } else rifty[way] = (got as string[]).map(stepOf);
    }
    if (process.env.TREE_REMOVAL_OUT)
      writeFileSync(process.env.TREE_REMOVAL_OUT, JSON.stringify({ native, rifty }, null, 2));
    if (rifty.terminalStar)
      expect(rifty.terminalStar[1]!.tree[RECORD], 'declared: ADR-0307').toBe('file');
    const both = (side: Record<string, Step[]>) =>
      Object.fromEntries(Object.entries(side).map(([way, steps]) => [way, compared(way, steps)]));
    expect(both(rifty)).toEqual(both(native));
  });
});
