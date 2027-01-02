import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
/**
 * The SDK (no-COI): the same copies and forge probe as
 * `tests/browser-unit/workbench-project-copy.spec.ts`, over a project of `npm-tree-removal`'s registry.
 */
import { PROBE } from '../browser-unit/fixtures/install-record-forge.ts';
import { withRegistry } from '../browser-unit/fixtures/npm-express/oracle.ts';
import { registry } from '../browser-unit/fixtures/npm-tree-removal.ts';
import {
  FORGE_SHELL,
  judgeCopies,
  judgeForge,
  keep,
} from '../browser-unit/fixtures/project-copy-hosts.ts';
import { PROGRAM, cellLine, cells } from '../browser-unit/fixtures/project-copy.ts';
import { type Page, expect, test } from './fixtures/test.ts';

const P = '/ss/app';
const PACKAGE_JSON = JSON.stringify({
  name: 'app',
  version: '1.0.0',
  dependencies: { '@scope/tool': '1.0.0', leaf: '1.0.0', plain: '1.0.0' },
});
const install = (dir: string) => `(cd ${dir} && npm install > /dev/null 2>&1)`;

/** In an installed `/ss/app`: each line of `plan`, or the forge sequence. */
async function inSdk(
  page: Page,
  files: Record<string, string>,
  job: { plan: readonly string[] } | { forge: true },
) {
  let out: unknown;
  await withRegistry(registry, async (_dir, origin) => {
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    await page.goto('/no-coi-harness.html');
    out = await page.evaluate(
      async ({ root, origin, files, job, shell }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace: 'project-copy', persistence: 'ephemeral' },
          toolchain: {
            registryOrigin: origin,
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const dir of ['lib', 'src']) await s.fs.mkdir(`/ss/app/${dir}`, { recursive: true });
          for (const [name, text] of Object.entries(files))
            await s.fs.writeFile(`/ss/app/${name}`, text);
          const run = async (line: string) => {
            const r = await s.project({ root: '/ss/app' }).run(line).completion;
            return { code: r.exitCode as number, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
          };
          await run('npm install');
          if ('plan' in job) {
            const outs: string[] = [];
            for (const line of job.plan) outs.push((await run(line)).out);
            return outs;
          }
          const results: Record<string, unknown> = {};
          results.safe = await run('node probe.cjs');
          for (const [name, line] of shell) {
            const r = await run(line);
            const ls = await run('ls -a node_modules | grep -c rifty-install-stamp');
            results[`sh ${name}`] =
              `exit ${r.code} ${r.out.trim().slice(0, 300)} | record ${ls.out.trim()}`;
          }
          // Each `L …` call after an install of its own.
          const list = JSON.parse((await run("node probe.cjs '' list")).out) as string[];
          for (const name of list.filter((x) => x.startsWith('L '))) {
            const before = await run('npm install');
            const has = await run('ls -a node_modules | grep -c rifty-install-stamp');
            results[name] = {
              install: before.code,
              has: has.out.trim(),
              ...(await run(`node probe.cjs '${name}'`)),
            };
          }
          return results;
        } finally {
          s.dispose();
        }
      },
      {
        root: process.cwd(),
        origin: new URL(registryUpstream({})).origin,
        files: { ...files, 'package.json': PACKAGE_JSON },
        job,
        shell: FORGE_SHELL,
      },
    );
  });
  return out;
}

test('copies of an installed project as on Node, the install record left out at a record place', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(900_000);
  const list = cells(P, '/ss/out', 'leaf', install);
  const files = {
    'app.js': 'a',
    'lib/util.js': 'l',
    'src/main.js': 's',
    'zz.txt': 'z',
    'project-copy.cjs': PROGRAM,
  };
  const outs = (await inSdk(page, files, { plan: list.map((c) => c.line) })) as string[];
  const { lines, problems } = judgeCopies(
    'no-coi',
    list.map((c, i) => `${c.name}: ${cellLine(outs[i] ?? '')}`),
  );
  console.log(lines[0]);
  keep('no-coi-copies.txt', lines);
  expect(problems).toEqual([]);
});

test('no way of the forge probe puts bytes at the record or takes its trust', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(900_000);
  const run = (await inSdk(page, { 'x.txt': 'xx', 'probe.cjs': PROBE }, { forge: true })) as Record<
    string,
    unknown
  >;
  const { lines, problems } = judgeForge('no-coi', run);
  console.log(lines[0]);
  keep('no-coi-forge.txt', lines);
  expect(problems).toEqual([]);
});
