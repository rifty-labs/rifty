import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { GIT_TEST, gitServer } from '../browser-unit/git-server.ts';
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

test.use(GIT_TEST);
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'Chromium streams git POSTs over HTTP/2',
);

let home: string;
let server: ReturnType<typeof gitServer>;
let added: string;
test.beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'rifty-changesets-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: home,
      encoding: 'utf8',
      env: {
        HOME: home,
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'T',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 'T',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    });
  git('init', '-qb', 'main');
  mkdirSync(join(home, '.changeset'));
  const write = (path: string, text: string) => writeFileSync(join(home, path), text);
  write(
    'package.json',
    readFileSync(
      new URL('../registry-locks/nocoi-changesets/package.json', import.meta.url),
      'utf8',
    ),
  );
  const lock = registryLock('nocoi-changesets');
  if (lock) write('package-lock.json', lock);
  write('.gitignore', 'node_modules\n');
  write(
    '.changeset/config.json',
    JSON.stringify({
      changelog: '@changesets/cli/changelog',
      commit: false,
      fixed: [],
      linked: [],
      access: 'public',
      baseBranch: 'main',
      updateInternalDependencies: 'patch',
      ignore: [],
    }),
  );
  write('.changeset/old.md', '---\n"pkg-a": minor\n---\n\nAdd it\n');
  git('add', '.');
  git('commit', '-qm', 'add');
  added = git('rev-parse', 'HEAD').slice(0, 7);
  git('mv', '.changeset/old.md', '.changeset/new.md');
  git('commit', '-qm', 'rename');
  // The first deepen by 50 still leaves a shallow root.
  for (let i = 0; i < 51; i++) git('commit', '--allow-empty', '-qm', String(i));
  git('clone', '-q', '--bare', '.', 'repo.git');
  server = gitServer(home);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
test.afterAll(() => {
  server?.close();
  rmSync(home, { recursive: true, force: true });
});

for (const coi of [true, false]) {
  test(`changeset version credits the original commit (COI ${coi})`, async ({ page }) => {
    const oracle = `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`;
    await page.goto(coi ? oracle : '/no-coi-harness.html');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(coi);
    if (coi)
      await bootOwner(page, {
        workspaceId: 'changeset-version',
        template: 'hidden-empty',
        persistence: 'ephemeral',
      });
    const sdk = coi
      ? undefined
      : await page.evaluateHandle(
          async ({ root, origin }) => {
            const { createSandbox } = (await import(
              `/@fs${root}/packages/rifty/src/index.ts`
            )) as typeof import('../../packages/rifty/src/index.ts');
            const sandbox = await createSandbox({
              requireCrossOriginIsolation: false,
              skipServiceWorker: true,
              storage: { persistence: 'ephemeral' },
              toolchain: {
                workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
                registryUrl: '/npm-registry',
                registryOrigin: origin,
              },
            });
            await sandbox.fs.mkdir('/app', { recursive: true });
            return { sandbox, project: sandbox.project({ root: '/app' }) };
          },
          { root: process.cwd(), origin: new URL(registryUpstream({})).origin },
        );
    const run = (line: string) =>
      sdk
        ? sdk.evaluate(async ({ project }, line) => {
            const { exitCode, stdout, stderr } = await project.run(line).completion;
            return { exit: exitCode, out: stdout + stderr };
          }, line)
        : execLine(page, line);
    const ok = async (line: string) => {
      const { exit, out } = await run(line);
      expect(exit, `${line}\n${out}`).toBe(0);
      return out;
    };
    try {
      const proxy = `RIFTY_GIT_CORS_PROXY=https://git.test:${(server.address() as AddressInfo).port}`;
      for (const shallow of [false, true]) {
        const repo = shallow ? 'shallow' : 'full';
        await ok(
          `${proxy} git clone ${shallow ? '--depth 1 ' : ''}https://host.test/repo.git ${repo}`,
        );
        const inRepo = (cmd: string) => ok(`(cd ${repo} && ${cmd})`);
        await inRepo('npm install');
        if (!shallow) {
          await inRepo('npx changeset add --empty');
        }
        await inRepo(`${proxy} npx changeset version`);
        // Node 24.16.0, @changesets/cli 3.2.0, git 2.56.1.
        expect
          .soft(await inRepo('cat CHANGELOG.md'))
          .toBe(`# pkg-a\n\n## 1.1.0\n\n### Minor Changes\n\n- ${added}: Add it\n`);
        expect
          .soft(await run(`(cd ${repo} && git rev-parse --is-shallow-repository)`))
          .toEqual({ exit: 0, out: 'false\n' });
      }
    } finally {
      if (sdk) await sdk.evaluate(({ sandbox }) => sandbox.dispose());
      else await closeOwner(page);
    }
  });
}
