import { GIT_TEST } from '../browser-unit/git-server.ts';
import { changesetRepo, inTerminal } from './changesets.ts';
import { expect, test } from './fixtures/test.ts';

test.use(GIT_TEST);
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'Chromium streams git POSTs over HTTP/2',
);

let tip: string;
let repo: Awaited<ReturnType<typeof changesetRepo>>;
test.beforeAll(async () => {
  repo = await changesetRepo(({ git, write }) => {
    write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
    for (const name of ['a', 'b']) {
      write(
        `packages/${name}/package.json`,
        JSON.stringify({ name: `lib-${name}`, version: '1.0.0' }),
      );
    }
    write('packages/a/file', 'first\n');
    write('.changeset/removed.md', '---\n"lib-b": patch\n---\n\nOld\n');
    write('draft.md', '---\n"lib-a": minor\n---\n\nAdd it\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    git('switch', '-qc', 'topic');
    git('commit', '--allow-empty', '-qm', 'topic');
    git('switch', '-q', 'main');
    git('commit', '--allow-empty', '-qm', 'main');
    tip = git('rev-parse', 'HEAD').trim();
  });
});
test.afterAll(() => repo?.close());

for (const coi of [true, false]) {
  test(`changeset status sees unstaged workspace changes (COI ${coi})`, ({ page }) =>
    inTerminal(page, coi, repo.port, async ({ proxy, ok, run }) => {
      for (const shallow of [true, false]) {
        const clone = shallow ? 'shallow' : 'full';
        await ok(
          `${proxy} git clone ${shallow ? '--depth 1 --no-single-branch ' : ''}https://host.test/repo.git ${clone}`,
        );
        const inRepo = (cmd: string) => ok(`(cd ${clone} && ${cmd})`);
        await inRepo('npm install');
        if (shallow) {
          expect(await inRepo('git merge-base main HEAD')).toBe(`${tip}\n`);
          expect(await inRepo('npx changeset status')).toContain('Packages to be bumped:');
          expect(await run('(cd shallow && git merge-base origin/topic HEAD)')).toEqual({
            exit: 1,
            out: '',
          });
          const missing = await run('(cd shallow && npx changeset status --since=origin/topic)');
          expect(missing.exit).toBe(1);
          expect(missing.out).toContain('Failed to find where HEAD diverged from "origin/topic"');
          continue;
        }
        await inRepo('git switch -c feature origin/topic');
        await inRepo('git rm .changeset/removed.md');
        await inRepo('echo second > packages/a/file');
        const warning = await run('(cd full && npx changeset status)');
        expect(warning.exit).toBe(1);
        expect(warning.out).toContain(
          'Some packages have been changed but no changesets were found',
        );
        await inRepo('git mv draft.md .changeset/new.md');
        expect(await inRepo('npx changeset status')).toContain('lib-a');
        const pkg = (cmd: string) => inRepo(`cd packages/b && ${cmd}`);
        expect(await pkg('git rev-parse --show-cdup')).toBe('../../\n');
        expect
          .soft(await pkg(`git diff --name-only --no-relative ${tip}`))
          .toBe('.changeset/new.md\n.changeset/removed.md\npackages/a/file\n');
        // Node 24.16.0, @changesets/cli 3.2.0, git 2.56.1.
        const plan = {
          changesets: [
            { releases: [{ name: 'lib-a', type: 'minor' }], summary: 'Add it', id: 'new' },
          ],
          releases: [
            {
              name: 'lib-a',
              type: 'minor',
              oldVersion: '1.0.0',
              changesets: ['new'],
              newVersion: '1.1.0',
            },
          ],
        };
        await inRepo('npx changeset status --output=plan.json');
        expect(JSON.parse(await inRepo('cat plan.json'))).toEqual(plan);
        // An untracked changeset would enter the plan if --since were ignored.
        await inRepo('cp .changeset/new.md .changeset/draft.md');
        expect(await pkg('npx changeset status --since=main')).toContain('lib-a');
        await pkg('npx changeset status --since=main --output=plan.json');
        expect(JSON.parse(await pkg('cat plan.json'))).toEqual(plan);
        expect(await pkg(`git diff --name-only --diff-filter=d --no-relative ${tip}`)).toBe(
          '.changeset/new.md\npackages/a/file\n',
        );
      }
    }));
}
