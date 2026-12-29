import { spawnSync } from 'node:child_process';
import { beforeAll, expect, it } from 'vitest';
import { Repo, base, root, session } from './_host-git.ts';

const path = 'script.sh';
const chmod = (r: Repo) => r.chmod(path, 0o755);
beforeAll(() => {
  const r = new Repo(base).mkdir('.').git('init', '-q', '-b', 'main');
  r.write(path, 'echo hi\n')
    .chmod(path, 0o644)
    .write('run', 'run\n')
    .chmod('run', 0o755)
    .git('add', '.')
    .git('commit', '-qm', 'base');
  r.git('branch', 'same')
    .git('checkout', '-qb', 'next')
    .write(path, 'changed\n')
    .git('commit', '-qam', 'next')
    .git('checkout', '-q', 'main');
});
const status = [
  ['status'],
  ['status', '--short'],
  ['status', '--porcelain=v1', '-z'],
  ['status', '-sb', '--', path],
  ['status', '-uno'],
];
const lists = (...args: string[]) =>
  ['--name-only', '--name-status', '--numstat', '--stat', '--shortstat'].map((flag) => [
    'diff',
    flag,
    ...args,
  ]);
for (const form of ['-A', '-u', '.', path]) {
  it(`chmod +x, status and add ${form} beside Git`, async () => {
    const { git, rifty } = await session(chmod, [
      ...status,
      ['add', form],
      ...status,
      ['commit', '-qm', 'publish'],
    ]);
    expect(git.said[1]).toMatchObject({ out: ' M script.sh\n' });
    expect(git.index).toMatch(/100755 .*\tscript.sh/);
    expect(rifty).toEqual(git);
  });
  it(`core.fileMode=false keeps both indexed modes on add ${form}`, async () => {
    const { git, rifty } = await session(
      (r) =>
        chmod(r)
          .chmod('run', 0o644)
          .git('config', 'core.fileMode', 'false')
          .write(path, 'edit\n')
          .write('run', 'edit\n')
          .write('new', 'new\n')
          .chmod('new', 0o755),
      [
        ['add', form],
        ['status', '-s'],
      ],
    );
    expect(git.index).toMatch(/100644 .*\tscript.sh/);
    expect(git.index).toMatch(/100755 .*\trun/);
    expect(rifty).toEqual(git);
  });
}
it('a mode staged then undone is modified twice', async () => {
  const { git, rifty } = await session(
    (r) => chmod(r).git('add', path).chmod(path, 0o644),
    [...status, ...lists(), ...lists('--cached'), ...lists('HEAD')],
  );
  expect(git.said[1]).toMatchObject({ out: 'MM script.sh\n' });
  expect(rifty).toEqual(git);
});
it.each(['-m', '-am'])('a staged mode undone on disk through commit %s', async (flag) => {
  const { git, rifty } = await session(
    (r) => chmod(r).git('add', path).chmod(path, 0o644),
    [
      ['status', '--short'],
      ['diff'],
      ['diff', '--staged'],
      ['commit', flag, 'publish'],
      ['status', '--short'],
    ],
  );
  expect(git.said[0]).toMatchObject({ out: 'MM script.sh\n' });
  expect(git.said[1]).toMatchObject({
    out: expect.stringContaining('old mode 100755\nnew mode 100644'),
  });
  expect(git.said[2]).toMatchObject({
    out: expect.stringContaining('old mode 100644\nnew mode 100755'),
  });
  expect(git.said[3]).toMatchObject({ code: flag === '-m' ? 0 : 1 });
  if (flag === '-am') {
    // compat/git.md, commit: rifty prints only the last line of the refusal.
    const out = 'nothing to commit, working tree clean\n';
    const refusal = git.said[3] as { out: string };
    expect(refusal.out).toBe(`On branch main\n${out}`);
    expect(rifty.said[3]).toMatchObject({ out });
    expect(rifty).toEqual({ ...git, said: git.said.with(3, { ...refusal, out }) });
    return;
  }
  expect(rifty).toEqual(git);
});
it('a mode-only edit in diff <rev> and its summary forms', async () => {
  const { git, rifty } = await session(chmod, [['diff', 'main'], ...lists('main')]);
  expect(git.said[1]).toMatchObject({ out: 'script.sh\n' });
  expect(rifty).toEqual(git);
});
it('worktree and staged patches with only a mode change', async () => {
  const { git, rifty } = await session(chmod, [
    ['diff'],
    ['diff', 'HEAD'],
    ['add', path],
    ['diff', '--cached'],
  ]);
  expect(git.said[0]).toMatchObject({
    out: 'diff --git a/script.sh b/script.sh\nold mode 100644\nnew mode 100755\n',
  });
  expect(rifty).toEqual(git);
});
it('core.fileMode=false ignores only the worktree bit', async () => {
  const { git, rifty } = await session(
    (r) => chmod(r).git('add', path).chmod(path, 0o644).git('config', 'core.fileMode', 'false'),
    [...status, ...lists(), ...lists('--cached'), ...lists('HEAD'), ['add', path]],
  );
  expect(git.said[1]).toMatchObject({ out: 'M  script.sh\n' });
  expect(rifty).toEqual(git);
});
it.each(['-c', 'GIT_CONFIG_COUNT'])('core.fileMode=false from %s for one command', async (by) => {
  const set = by === '-c' ? ['-c', 'core.fileMode=false'] : [];
  const env = set.length
    ? {}
    : {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'core.fileMode',
        GIT_CONFIG_VALUE_0: 'false',
      };
  const { git, rifty } = await session(
    (r) => chmod(r).write('run', 'edit\n').chmod('run', 0o644),
    [
      ['status', '-s'],
      ['diff', '--name-status'],
      ['add', '-A'],
      ['status', '-s'],
      ['commit', '-qam', 'edit'],
      ['checkout', 'next'],
    ].map((line) => [...set, ...line]),
    '',
    env,
  );
  expect(git.index).toMatch(/100755 .*\trun/);
  expect(git.said[0]).toMatchObject({ out: ' M run\n' });
  expect(rifty).toEqual(git);
});
for (const ignored of [false, true]) {
  it(`stash and pop keep the executable mode with core.fileMode=${!ignored}`, async () => {
    const { git, rifty } = await session(
      (r) => chmod(r).chmod('run', 0o644).git('config', 'core.fileMode', String(!ignored)),
      ignored
        ? [['stash'], ['status', '-s']]
        : [['stash'], ['status', '-s'], ['stash', 'pop'], ['status', '-s']],
    );
    expect(rifty.files).toEqual(git.files);
    expect(rifty.index).toEqual(git.index);
    expect(rifty.refs).toEqual(git.refs);
    expect(rifty.said.at(-1)).toEqual(git.said.at(-1));
  });
  for (const branch of ['same', 'next'])
    it(`checkout ${branch} with core.fileMode=${!ignored}`, async () => {
      const { git, rifty } = await session(
        (r) => chmod(r).git('config', 'core.fileMode', String(!ignored)),
        [
          ['checkout', branch],
          ['status', '-s'],
        ],
      );
      expect(rifty).toEqual(git);
    });
}
it('group and other execute permissions alone leave the index unchanged', async () => {
  const { git, rifty } = await session(
    (r) => r.chmod(path, 0o655),
    [...status, ['add', path], ['status', '-s']],
  );
  expect(git.index).toMatch(/100644 .*\tscript.sh/);
  expect(rifty).toEqual(git);
});
it('a chmod beside a content edit stays on disk through stash with core.fileMode=false', async () => {
  const { git, rifty } = await session(
    (r) => chmod(r).git('config', 'core.fileMode', 'false').write('run', 'edit\n'),
    [
      ['stash', 'push'],
      ['status', '-s'],
      ['stash', 'pop'],
      ['status', '-s'],
    ],
  );
  expect(rifty.files).toEqual(git.files);
  expect(rifty.index).toEqual(git.index);
  expect(rifty.refs).toEqual(git.refs);
  expect(rifty.said[1]).toEqual(git.said[1]);
  expect(rifty.said[3]).toEqual(git.said[3]);
});
it('executable removed: add -u and commit carry the 100644 mode', async () => {
  const { git, rifty } = await session(
    (r) => r.chmod('run', 0o644),
    [
      ['status', '-s'],
      ['add', '-u'],
      ['status', '-s'],
      ['commit', '-qm', 'drop'],
    ],
  );
  expect(git.index).toMatch(/100644 .*\trun/);
  expect(rifty).toEqual(git);
});

for (const command of ['checkout', 'merge', 'switch', 'cherry-pick']) {
  it.each(['run', 'script.sh'])(`${command} beside chmod of %s`, async (file) => {
    const { git, rifty } = await session(
      (r) => r.chmod(file, file === 'run' ? 0o644 : 0o777),
      [
        [command, 'next'],
        ['status', '--short'],
      ],
    );
    expect(rifty.files).toEqual(git.files);
    expect(rifty.index).toEqual(git.index);
    expect(rifty.head).toEqual(git.head);
    expect(rifty.tip).toEqual(git.tip);
    expect(rifty.said[0]).toMatchObject({ code: (git.said[0] as { code: number }).code });
    expect(rifty.said[1]).toEqual(git.said[1]);
  });
}

it('git rm refuses a mode-only edit', async () => {
  const { git, rifty } = await session(chmod, [['rm', path]]);
  expect(git.said[0]).toMatchObject({ code: 1 });
  expect(rifty).toEqual(git);
});

it.each(['text', 'chmod', 'removed', 'staged', 'staged mode', 'overlap', 'untracked'])(
  'revert alongside %s beside Git',
  async (change) => {
    const { git, rifty } = await session(
      (r) => {
        if (change === 'untracked')
          return r.git('rm', '-q', path).git('commit', '-qm', 'drop').write(path, 'mine\n');
        r.git('checkout', '-q', 'next');
        if (change === 'overlap') return chmod(r);
        if (change === 'removed') return r.rm('run');
        if (change === 'text' || change === 'staged') r.write('run', 'mine\n');
        else r.chmod('run', 0o644);
        if (change.startsWith('staged')) r.git('add', 'run');
      },
      [
        ['revert', 'HEAD'],
        ['status', '--short'],
      ],
    );
    const code = ['text', 'chmod', 'removed'].includes(change) ? 0 : 128;
    expect(git.said[0]).toMatchObject({ code });
    expect(rifty.said[0]).toMatchObject({ code });
    expect(rifty.files).toEqual(git.files);
    expect(rifty.index).toEqual(git.index);
    expect(rifty.tip).toEqual(git.tip);
    expect(rifty.said[1]).toEqual(git.said[1]);
  },
);

it.each([
  ['add', 'l'],
  ['add', '-A'],
])('core.symlinks=false keeps a link represented by a file on %s %s', async (verb, arg) => {
  const { git, rifty } = await session(
    (r) =>
      r
        .link('script.sh', 'l')
        .git('add', 'l')
        .git('commit', '-qm', 'link')
        .git('config', 'core.symlinks', 'false')
        .rm('l')
        .write('l', 'script.sh'),
    [['status', '-s'], ['diff'], [verb, arg], ['status', '-s']],
  );
  expect(git.said[0]).toMatchObject({ out: '' });
  expect(git.index).toMatch(/120000 .*\tl/);
  expect(rifty).toEqual(git);
});

// The commit takes HEAD's mode, 100644 of a new file. The staged one stays staged.
const stagedModes: Record<string, [path: string, setup: (r: Repo) => unknown]> = {
  '+x': [path, (r) => r.git('update-index', '--chmod=+x', path)],
  '+x, the disk too': [path, (r) => chmod(r).git('update-index', '--chmod=+x', path)],
  '+x, then an edit': [
    path,
    (r) => r.git('update-index', '--chmod=+x', path).write(path, 'edit\n'),
  ],
  '+x and an edit': [
    path,
    (r) => r.write(path, 'edit\n').git('add', path).git('update-index', '--chmod=+x', path),
  ],
  '-x': ['run', (r) => r.git('update-index', '--chmod=-x', 'run')],
  '-x, then an edit': [
    'run',
    (r) => r.git('update-index', '--chmod=-x', 'run').write('run', 'edit\n'),
  ],
  '+x, a link in HEAD': [
    'l',
    (r) =>
      r
        .link('run', 'l')
        .git('add', 'l')
        .git('commit', '-qm', 'link')
        .rm('l')
        .write('l', 'file\n')
        .git('add', 'l')
        .git('update-index', '--chmod=+x', 'l'),
  ],
  '+x, a directory in HEAD': [
    'd',
    (r) =>
      r
        .write('d/a', 'a\n')
        .git('add', 'd')
        .git('commit', '-qm', 'directory')
        .rm('d')
        .write('d', 'file\n')
        .git('add', 'd')
        .git('update-index', '--chmod=+x', 'd'),
  ],
  'new +x': [
    'd/new',
    (r) => r.write('d/new', 'new\n').git('add', 'd').git('update-index', '--chmod=+x', 'd/new'),
  ],
  'new +x, then an edit': [
    'd/new',
    (r) =>
      r
        .write('d/new', 'new\n')
        .git('add', 'd')
        .git('update-index', '--chmod=+x', 'd/new')
        .write('d/new', 'edit\n'),
  ],
};
for (const form of [['--'], ['-o', '--'], ['--amend', '--'], ['-i', '--']])
  it.each(Object.entries(stagedModes))(
    `core.fileMode=false, commit ${form.join(' ')} <path> beside a staged %s`,
    async (_, [file, setup]) => {
      const { git, rifty } = await session(
        (r) => {
          r.git('config', 'core.fileMode', 'false');
          setup(r);
        },
        [
          ['commit', '-qm', 'part', ...form, file],
          ['status', '-s'],
          ['commit', '-qm', 'rest'],
        ],
      );
      const { said, ...left } = rifty;
      const { said: asked, ...kept } = git;
      expect(left).toEqual(kept);
      expect(said[1]).toEqual(asked[1]);
      const codes = (all: unknown[]) => all.map((one) => (one as { code: number }).code);
      expect(codes(said)).toEqual(codes(asked));
    },
  );

for (const form of [['--'], ['-o', '--'], ['--amend', '--'], ['-i', '--'], ['-a']])
  it.each(['+x', '-x', '+x, then an edit', 'new +x'])(
    `core.fileMode=false, the index a hook of commit ${form.join(' ')} sees beside a staged %s`,
    async (name) => {
      const [file, setup] = stagedModes[name] as (typeof stagedModes)[string];
      // The second diff, against the disk, tells the mode of a new file.
      const list = `git diff --cached --name-status
git diff --cached | grep -E '^(old|new) mode'
echo disk
git -c core.fileMode=true diff | grep -E '^(old|new) mode'
true`;
      const { git, rifty } = await session(
        (r) => {
          r.git('config', 'core.fileMode', 'false');
          setup(r);
          // Something to commit besides, so that the hook runs.
          r.write('run2', 'x')
            .git('add', 'run2')
            .git('commit', '-qm', 'two', 'run2')
            .write('run2', 'y');
          for (const hook of ['pre-commit', 'post-commit'])
            r.write(`.git/hooks/${hook}`, `#!/bin/sh\n${list}\n`).chmod(
              `.git/hooks/${hook}`,
              0o755,
            );
        },
        [['commit', '-qm', 'part', ...form, ...(form[0] === '-a' ? [] : [file, 'run2'])]],
      );
      expect((git.said[0] as { err: string }).err).toContain('disk');
      expect(rifty).toEqual(git);
    },
  );

// base, ours, theirs; 0: the side has no such file.
const sides = {
  'ours +x': [0o644, 0o755, 0o644],
  'ours -x': [0o755, 0o644, 0o755],
  'theirs +x': [0o644, 0o644, 0o755],
  'gone in ours': [0o755, 0, 0o644],
  'new in both': [0, 0o755, 0o644],
};
for (const line of [
  ['add', path],
  ['add', '-A'],
  ['commit', '-qam', 'resolved'],
  ['commit', '-qi', '-m', 'resolved', path],
  ['commit', '-qm', 'resolved', path],
])
  it.each(Object.entries(sides))(
    `core.fileMode=false, ${line.join(' ')} settles a conflict with the mode of %s`,
    async (_, modes) => {
      const { git, rifty } = await session(
        (r) => {
          r.git('config', 'core.fileMode', 'false').git('rm', '-q', '--cached', path);
          const run = 'f5bdd214e01603ecd6c83be9f66d88579c588ec6';
          const input = modes
            .map((mode, i) => (mode ? `100${mode.toString(8)} ${run} ${i + 1}\t${path}\n` : ''))
            .join('');
          const env = { PATH: process.env.PATH, HOME: root };
          spawnSync('git', ['update-index', '--index-info'], { cwd: r.dir, env, input });
          r.write(path, 'resolved\n');
        },
        [line, ['status', '-s']],
      );
      expect(git.index).toMatch(/ 0\tscript.sh/);
      expect(rifty).toEqual(git);
    },
  );

// Declared in compat: what `stash` itself says on stdout.
const answers = (all: unknown[]) =>
  (all as { line: string[]; out: string }[]).map((one) =>
    one.line[0] === 'stash' ? { ...one, out: '' } : one,
  );
const stagedBit = (r: Repo) => chmod(r).git('update-index', '--chmod=+x', path);
const stashed: Record<string, (r: Repo) => unknown> = {
  'chmod +x': chmod,
  'chmod +x beside an edit': (r) => chmod(r).write('run', 'edit\n'),
  'a staged +x': stagedBit,
  'a staged +x, undone on the disk': (r) => stagedBit(r).chmod(path, 0o644),
  'a staged +x, then an edit': (r) => stagedBit(r).write(path, 'edit\n'),
  'a new file staged +x': (r) =>
    r
      .write('new', 'new\n')
      .chmod('new', 0o755)
      .git('add', 'new')
      .git('update-index', '--chmod=+x', 'new'),
};
for (const track of [true, false])
  for (const line of [['pop'], ['apply'], ['pop', '--index'], ['apply', '--index']])
    it.each(Object.entries(stashed))(
      `core.fileMode=${track}, stash ${line.join(' ')} of %s`,
      async (name, setup) => {
        const { git, rifty } = await session(
          (r) => {
            r.git('config', 'core.fileMode', String(track));
            setup(r);
          },
          // Nothing to stash: the next one would have no entry.
          !track && name === 'chmod +x'
            ? [
                ['stash', '-q'],
                ['status', '-s'],
              ]
            : [
                ['stash', '-q'],
                ['status', '-s'],
                ['stash', ...line, '-q'],
                ['status', '-s'],
                ['diff', '--cached', '--name-status'],
                ['diff', '--name-status'],
              ],
        );
        // The commits differ in their dates.
        const { refs: _, said, ...left } = rifty;
        const { refs: __, said: asked, ...kept } = git;
        expect(left).toEqual(kept);
        expect(answers(said)).toEqual(answers(asked));
      },
    );

// The disk has the file as HEAD does, the index an edit. A chmod after the stash is no change of it.
it.each([
  ['pop', []],
  ['apply', []],
  ['apply', ['script.sh']],
])(
  'core.fileMode=false, stash %s --index over a chmod, beside edits of %j',
  async (verb, others) => {
    const setup = (r: Repo) => {
      r.git('config', 'core.fileMode', 'false').write('run', 'edit\n').git('add', 'run');
      r.write('run', 'run\n');
      for (const file of others) r.write(file, 'edit\n');
      // Saved by git, which then leaves HEAD's files.
      r.git('stash', '-q').chmod('run', 0o644);
    };
    const { git, rifty } = await session(setup, [
      ['stash', verb, '--index', '-q'],
      ['status', '-s'],
    ]);
    expect(git.said[0]).toMatchObject({ code: 0 });
    expect(git.index).toMatch(/100755 .*\trun/);
    expect({ ...rifty, said: answers(rifty.said) }).toEqual({ ...git, said: answers(git.said) });
  },
);

it('core.fileMode=false, a chmod is no local change where a stash conflicts', async () => {
  const { rifty } = await session(
    (r) =>
      r
        .git('config', 'core.fileMode', 'false')
        .rm(path)
        .git('stash', '-q')
        .write(path, 'mine\n')
        .git('commit', '-qam', 'mine')
        .chmod(path, 0o755),
    [
      ['stash', 'apply'],
      ['status', '-s'],
    ],
  );
  // git leaves a conflict here, which rifty refuses by name.
  expect(rifty.said[0]).toMatchObject({
    code: 128,
    err: 'fatal: Not implemented: git.stash.conflict\n',
  });
  expect(rifty.files).toContain('script.sh* mine\n');
});
