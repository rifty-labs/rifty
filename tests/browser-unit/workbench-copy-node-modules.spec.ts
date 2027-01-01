import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';
import { COPY, type Copies, SHAPE, type Shape, nodeCopies } from './fixtures/copy-node-modules.ts';

/** rifty over the Workbench's installed tree: the tree's shape, then `copy.cjs` and `cp -r` into `into`. */
async function riftyCopies(page: Page, into: string) {
  await gotoHarness(page);
  return page.evaluate(
    async ({ lock, COPY, SHAPE, into }) => {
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
          projects.vite({
            id: 'copy-node-modules',
            viteVersion: '7.3.6',
            files: { '/index.html': '<h1>x</h1>', ...lock, '/copy.cjs': COPY, '/shape.cjs': SHAPE },
          }),
        );
        const run = async (line: string) => {
          const terminal = session.terminals.open();
          let out = '';
          const detach = terminal.attach((chunk, stream) => {
            if (stream === 'stdout') out += chunk;
          });
          const exit = await terminal.run(line).exited;
          detach();
          await terminal.close();
          if (exit.code !== 0) throw new Error(`${line}: exit ${exit.code}\n${out}`);
          return out.replaceAll('\r', '');
        };
        const shape = JSON.parse(await run('node shape.cjs'));
        const base = '/tmp/copies';
        const program = JSON.parse(
          await run(`mkdir -p ${base} && node copy.cjs ${base} '${into}'`),
        );
        const target = into === '' ? `${base}/shell` : `${base}/shell/${into}`;
        const exit = Number(
          (await run(`mkdir -p ${base}/shell; cp -r node_modules ${target}; echo $?`)).trim(),
        );
        const held = JSON.parse(await run(`node copy.cjs ${base} '' ${target}`));
        return { shape, copies: { program, shell: { exit, held } } };
      } finally {
        await workbench.close();
      }
    },
    { lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'), COPY, SHAPE, into },
  ) as Promise<{ shape: Shape; copies: Copies }>;
}

test('copying installed node_modules elsewhere copies every entry, the install record too, as on Node', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { shape, copies } = await riftyCopies(page, '');
  expect(shape.entries.some(([name]) => name === '.rifty-install-stamp.json')).toBe(true);
  const node = nodeCopies(shape, '');
  expect(node.program).toMatchObject({
    cpSync: 'ok',
    copyFileSync: true,
    cp: 'ok',
    promisesCp: 'ok',
  });
  expect(node.shell.exit).toBe(0);
  expect(copies).toEqual(node);
});
