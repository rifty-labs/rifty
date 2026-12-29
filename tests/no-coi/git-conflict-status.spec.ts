import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { expect, test } from './fixtures/test.ts';

const prepare = [
  'git init -q -b main',
  'echo base > f',
  'git add f',
  'git commit -qm base',
  'echo theirs > f',
  'git stash push -q',
  'echo ours > f',
  'git add f',
].join(' && ');

// OpenHands' change check and Cline's merge conflict list, on a real stash conflict.
const inspect = [
  'git --no-pager status --porcelain --untracked-files=no',
  'git diff --name-only --diff-filter=U',
  'git diff --cached --name-status --diff-filter=U',
].join(' && ');
const rename = 'git commit -qm resolved && git mv f renamed && git status --porcelain';
const resolve = 'git add f && git diff --name-only --diff-filter=U';

for (const coi of [true, false]) {
  test(`agents see the conflict until git add resolves it (COI ${coi})`, async ({ page }) => {
    const steps = [prepare, 'git stash apply --quiet --index 0', inspect, resolve, rename];
    await page.goto(
      coi
        ? `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`
        : '/no-coi-harness.html',
    );
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(coi);
    const run = async () => {
      if (coi) {
        await bootOwner(page, {
          workspaceId: 'conflict-status',
          template: 'hidden-empty',
          persistence: 'ephemeral',
        });
        try {
          const out = [];
          for (const step of steps) out.push(await execLine(page, step));
          return out;
        } finally {
          await closeOwner(page);
        }
      }
      return page.evaluate(
        async ({ root, steps }) => {
          const { createSandbox } = (await import(
            `/@fs${root}/packages/rifty/src/index.ts`
          )) as typeof import('../../packages/rifty/src/index.ts');
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          try {
            await sandbox.fs.mkdir('/repo', { recursive: true });
            const project = sandbox.project({ root: '/repo' });
            const out = [];
            for (const step of steps) {
              const { exitCode, stdout, stderr } = await project.run(step).completion;
              out.push({ exit: exitCode, out: stdout + stderr });
            }
            return out;
          } finally {
            sandbox.dispose();
          }
        },
        { root: process.cwd(), steps },
      );
    };
    const results = await run();
    expect(
      results.map((r) => r.exit),
      JSON.stringify(results),
    ).toEqual([0, 1, 0, 0, 0]);
    expect(results[2]?.out.replaceAll('\r\n', '\n')).toBe('UU f\nf\nU\tf\n');
    expect(results[3]?.out).toBe('');
    expect(results[4]?.out.trimEnd()).toBe('R  f -> renamed');
  });
}
