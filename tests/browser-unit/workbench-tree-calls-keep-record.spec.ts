/**
 * The Workbench (COI): `mkdir`, `utimes` and a refused `rename` at an installed tree keep the install
 * record, as Node keeps its tree; what Node removes takes the record. And no
 * way of the forge probe puts bytes at the record's place (ADR-0261). Numbers: the first line of each;
 * which calls the guard meets: `tests/integration/install-record-guard-coverage.test.ts`.
 */
import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';
import { PROBE, SHELL } from './fixtures/install-record-forge.ts';
import {
  TREE_CALLS_PROGRAM,
  judgeForge,
  judgeTreeCalls,
  keep,
  liveReference,
  recordedReference,
  treeCallLines,
} from './fixtures/tree-calls-hosts.ts';

/** Runs `plan` line by line in a fresh vite project's terminal; each line's output. */
async function inWorkbench(page: Page, files: Record<string, string>, plan: readonly string[]) {
  await gotoHarness(page);
  return page.evaluate(
    async ({ files, plan }) => {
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
          projects.vite({ id: 'tree-calls', viteVersion: '7.3.6', files }),
        );
        const out: string[] = [];
        for (const command of plan) {
          const terminal = session.terminals.open();
          let text = '';
          const detach = terminal.attach((chunk: string) => {
            text += chunk;
          });
          await terminal.run(command).exited;
          detach();
          await terminal.close();
          out.push(text.replaceAll('\r', ''));
        }
        return out;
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
      plan,
    },
  );
}

test('calls at an installed tree keep its record as Node keeps the tree', async ({ page }) => {
  test.setTimeout(900_000);
  const live = liveReference();
  if (live !== null)
    expect(live, 'tree-calls.reference.txt is what this Node and coreutils print').toBe(
      recordedReference(),
    );
  const outs = await inWorkbench(
    page,
    { '/tree-calls.cjs': TREE_CALLS_PROGRAM },
    treeCallLines('/home/project'),
  );
  const { lines, problems } = judgeTreeCalls('coi', outs);
  console.log(lines[0]);
  keep('coi-tree-calls.txt', lines);
  expect(problems).toEqual([]);
});

test('no way of the forge probe puts bytes at the record or takes its trust', async ({ page }) => {
  test.setTimeout(900_000);
  const raw = await forgeInWorkbench(page);
  const { lines, problems } = judgeForge('coi', raw);
  console.log(lines[0]);
  keep('coi-forge.txt', lines);
  expect(problems).toEqual([]);
});

// What the record is for: without it the next open installs over the tree, the user's edits with it.
test('an edit in node_modules outlives mkdir -p, touch, utimes and a refused rename, then a reopen', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  const seen = await page.evaluate(
    async ({ lock }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'required' },
      });
      const definition = projects.vite({
        id: 'edited-tree',
        viteVersion: '7.3.6',
        files: { '/index.html': '<h1>x</h1>', ...lock },
      });
      const line = async (
        session: Awaited<ReturnType<typeof workbench.openProject>>,
        text: string,
      ) => {
        const terminal = session.terminals.open();
        let out = '';
        const detach = terminal.attach((chunk: string) => {
          out += chunk;
        });
        const { code } = await terminal.run(text).exited;
        detach();
        await terminal.close();
        return `${out.replaceAll('\r', '').trim()} exit ${code}`;
      };
      const state =
        'tail -n 1 node_modules/picocolors/picocolors.js; cat node_modules/mine.txt; ls -a node_modules | grep -c rifty-install-stamp';
      try {
        let session = await workbench.openProject(definition);
        const calls = [
          'npm install > /dev/null',
          'echo "// USER EDIT" >> node_modules/picocolors/picocolors.js; echo mine > node_modules/mine.txt; mkdir emptydir',
          'mkdir -p node_modules',
          'touch node_modules',
          `node -e "require('fs').utimesSync('node_modules', 1, 1)"`,
          `node -e "try { require('fs').renameSync('emptydir', 'node_modules') } catch (e) { console.log(e.code) }"`,
        ];
        const answers: string[] = [];
        for (const call of calls) answers.push(await line(session, call));
        const before = await line(session, state);
        await session.close();
        session = await workbench.openProject(definition);
        return { answers, before, after: await line(session, state) };
      } finally {
        await workbench.close();
      }
    },
    { lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev') },
  );
  const kept = '// USER EDIT\nmine\n1 exit 0';
  expect(seen).toEqual({
    answers: [' exit 0', ' exit 0', ' exit 0', ' exit 0', ' exit 0', 'ENOTEMPTY exit 0'],
    before: kept,
    after: kept,
  });
});

async function forgeInWorkbench(page: Page) {
  await gotoHarness(page);
  return page.evaluate(
    async ({ files, shell }) => {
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
          projects.vite({ id: 'install-record-forge', viteVersion: '7.3.6', files }),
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
        '/x.txt': 'xx',
        '/probe.cjs': PROBE,
      },
      shell: SHELL,
    },
  );
}
