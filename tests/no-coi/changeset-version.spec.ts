import { changesetTest } from './changesets.ts';
import { expect } from './fixtures/test.ts';

let added: string;
changesetTest(
  'changeset version credits the original commit',
  ({ git, write }) => {
    write('.changeset/old.md', '---\n"pkg-a": minor\n---\n\nAdd it\n');
    git('add', '.');
    git('commit', '-qm', 'add');
    added = git('rev-parse', 'HEAD').slice(0, 7);
    git('mv', '.changeset/old.md', '.changeset/new.md');
    git('commit', '-qm', 'rename');
    // The first deepen by 50 still leaves a shallow root.
    for (let i = 0; i < 51; i++) git('commit', '--allow-empty', '-qm', String(i));
  },
  async ({ proxy, ok, run }) => {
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
  },
);
