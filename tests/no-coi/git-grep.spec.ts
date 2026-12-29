import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { expect, test } from './fixtures/test.ts';

const oracle = `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`;
const setup = `mkdir src && echo old > src/a.ts && git init -q && git add -A &&
printf 'first\\nexport enum App {}' > src/a.ts && echo 'export enum Other {}' > src/untracked.ts`;

test('Workbench: a build reads the paths from spawnSync before the first commit', async ({
  page,
}) => {
  await page.goto(oracle);
  await bootOwner(page, { workspaceId: 'git-grep', template: 'hidden-empty' });
  try {
    const ready = await execLine(page, setup);
    expect(ready.exit, ready.out).toBe(0);
    const scan = `const {status,stdout,stderr}=require("child_process").spawnSync("git",["grep","export enum"])
if(status!==0)throw Error(status+":"+stderr)
for(const file of new Set(stdout.toString().trim().split("\\n").map(line=>line.split(":")[0])))
  console.log(file,require("fs").readFileSync(file,"utf8").split("\\n")[1])`;
    const result = await execLine(page, `node -e '${scan}'`);
    expect(result.exit, result.out).toBe(0);
    expect(result.out.replaceAll('\r', '')).toBe('src/a.ts export enum App {}\n');
  } finally {
    await closeOwner(page);
  }
});

test('no-COI SDK: git grep in the terminal and a package script', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const sdk = await page.evaluateHandle(async (root) => {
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
    await sandbox.fs.mkdir('/repo', { recursive: true });
    return { sandbox, project: sandbox.project({ root: '/repo' }) };
  }, process.cwd());
  const run = (line: string) =>
    sdk.evaluate(async ({ project }, line) => {
      const { exitCode, stdout, stderr } = await project.run(line).completion;
      return { exitCode, stdout, stderr };
    }, line);
  try {
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
    expect(await run(setup)).toMatchObject({ exitCode: 0 });
    expect(await run("git grep -n 'export enum'")).toEqual({
      exitCode: 0,
      stdout: 'src/a.ts:2:export enum App {}\n',
      stderr: '',
    });
    await sdk.evaluate(({ sandbox }) =>
      sandbox.fs.writeFile(
        '/repo/package.json',
        JSON.stringify({ scripts: { scan: 'git grep -l enum -- src' } }),
      ),
    );
    const script = await run('npm run scan');
    expect(script.exitCode, script.stderr).toBe(0);
    expect(script.stdout.trim().split('\n').at(-1)).toBe('src/a.ts');
    expect(await run('git grep missing')).toEqual({ exitCode: 1, stdout: '', stderr: '' });
  } finally {
    await sdk.evaluate(({ sandbox }) => sandbox.dispose());
  }
});
