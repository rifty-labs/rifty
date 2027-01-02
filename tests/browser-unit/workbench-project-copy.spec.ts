/**
 * The Workbench (COI): a copy of an installed project's parts, as Node copies them but for the install
 * record, which a tree's copy leaves out where its copy would land at a record's place (ADR-0261); and
 * no way of the forge probe puts bytes at the record. Numbers: the first line of each.
 */
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';
import { PROBE } from './fixtures/install-record-forge.ts';
import {
  FORGE_SHELL,
  judgeCopies,
  judgeForge,
  keep,
  liveReference,
  recordedReference,
} from './fixtures/project-copy-hosts.ts';
import { PROGRAM, cellLine, cells } from './fixtures/project-copy.ts';

const P = '/home/project';
const install = (dir: string) => `(cd ${dir} && npm install > /dev/null 2>&1)`;

/** In a fresh vite project: each line of `plan`, or the forge sequence; each line's output. */
async function inWorkbench(
  page: Page,
  files: Record<string, string>,
  job: { plan: readonly string[] } | { forge: true },
) {
  await gotoHarness(page);
  return page.evaluate(
    async ({ files, job, shell }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });
      try {
        const session = await workbench.openProject(
          projects.vite({ id: 'project-copy', viteVersion: '7.3.6', files }),
        );
        const run = async (line: string) => {
          const terminal = session.terminals.open();
          let out = '';
          const detach = terminal.attach((chunk: string) => {
            out += chunk;
          });
          const exit = await terminal.run(line).exited;
          detach();
          await terminal.close();
          return { code: exit.code, out: out.replaceAll('\r', '') };
        };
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
        await workbench.close();
      }
    },
    {
      files: {
        '/index.html': '<h1>x</h1>',
        ...registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
        ...files,
      },
      job,
      shell: FORGE_SHELL,
    },
  );
}

test('copies of an installed project as on Node, the install record left out at a record place', async ({
  page,
}) => {
  test.setTimeout(900_000);
  const live = liveReference();
  if (live !== null)
    expect(live, 'project-copy.reference.txt is what this Node and coreutils print').toBe(
      recordedReference(),
    );
  const list = cells(P, '/tmp/out', 'vite', install);
  const files = {
    '/app.js': 'a',
    '/lib/util.js': 'l',
    '/src/main.js': 's',
    '/zz.txt': 'z',
    '/project-copy.cjs': PROGRAM,
  };
  const outs = (await inWorkbench(page, files, { plan: list.map((c) => c.line) })) as string[];
  const { lines, problems } = judgeCopies(
    'coi',
    list.map((c, i) => `${c.name}: ${cellLine(outs[i] ?? '')}`),
  );
  console.log(lines[0]);
  keep('coi-copies.txt', lines);
  expect(problems).toEqual([]);
});

test('no way of the forge probe puts bytes at the record or takes its trust', async ({ page }) => {
  test.setTimeout(900_000);
  const run = (await inWorkbench(
    page,
    { '/x.txt': 'xx', '/probe.cjs': PROBE },
    { forge: true },
  )) as Record<string, unknown>;
  const { lines, problems } = judgeForge('coi', run);
  console.log(lines[0]);
  keep('coi-forge.txt', lines);
  expect(problems).toEqual([]);
});
