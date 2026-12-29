import { beforeAll, expect, it } from 'vitest';
import { Repo, base, older, session } from './_host-git.ts';

beforeAll(() => {
  new Repo(base)
    .mkdir('.')
    .git('init', '-q', '-b', 'main')
    .write('a', 'one\n')
    .write('b', 'one\n')
    .write('d/c', 'one\n')
    .git('add', '.')
    .git('commit', '-qm', 'base');
});

function hook(repo: Repo, name: string, body: string, dir = '.git/hooks') {
  const path = `${dir}/${name}`;
  repo.write(path, `#!/bin/sh\n${body}\n`).chmod(path, 0o755);
}

function changes(r: Repo) {
  r.write('a', 'two\n').write('b', 'two\n').git('add', 'b');
}

const indexForms = [['-a'], ['-i', 'a'], ['-o', 'a'], ['a'], ['--amend', '--only']];
for (const args of [[], ['--amend'], ['--allow-empty'], ...indexForms]) {
  for (const code of [0, 3]) {
    it(`pre-commit stages a fix then exits ${code} on commit ${args.join(' ')}`, async () => {
      const { git, rifty } = await session(
        (r) => {
          changes(r);
          hook(
            r,
            'pre-commit',
            `set -e
git diff --cached --name-only
echo fixed >a
git add a
exit ${code}`,
          );
        },
        [
          ['commit', '-m', 'outer', ...args],
          ['show', 'HEAD:a'],
          ['show', 'HEAD:b'],
        ],
      );
      expect(rifty).toEqual(git);
    });
  }
}

it('hooks from a subdirectory, message edits, bypass and post-commit failure', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      const dir = '.husky/_';
      r.git('config', 'core.hooksPath', dir);
      hook(r, 'pre-commit', 'echo "$0 $GIT_PREFIX $GIT_INDEX_FILE $GIT_EDITOR"; test -f a', dir);
      hook(r, 'prepare-commit-msg', 'echo "$0 $*"; echo prepared >>"$1"', dir);
      hook(r, 'commit-msg', 'echo "$0 $*" >&2; echo checked >>"$1"', dir);
      hook(r, 'post-commit', 'git log -1 --format=%s; exit 2', dir);
    },
    [
      ['commit', '-m', 'outer'],
      ['commit', '--amend', '--no-edit', '--no-verify'],
    ],
    'd',
  );
  expect(rifty).toEqual(git);
});

for (const phase of ['prepare-commit-msg', 'commit-msg']) {
  for (const args of [[], ['--amend'], ...indexForms]) {
    it(`${phase} can stage for the next commit, not this tree (${args})`, async () => {
      const { git, rifty } = await session(
        (r) => {
          changes(r);
          hook(r, phase, 'echo fixed > a; git add a');
          hook(r, 'post-commit', 'echo "$GIT_INDEX_FILE"; git diff --cached --name-only');
        },
        [['commit', '-m', 'message', ...args]],
      );
      expect(rifty).toEqual(git);
    });
  }
  it(`${phase} can reject a commit`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        hook(r, 'prepare-commit-msg', 'echo prepare');
        hook(r, 'commit-msg', 'echo validate');
        hook(r, 'post-commit', 'echo post');
        hook(r, phase, 'echo rejected; exit 4');
      },
      [['commit', '-m', 'message']],
    );
    expect(rifty).toEqual(git);
  });
}

it('an empty message after the hooks stops the commit', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(r, 'commit-msg', 'echo " " >"$1"');
    },
    [['commit', '-m', 'message']],
  );
  expect(rifty).toEqual(git);
});

it('a commit in pre-commit moves HEAD [fault: concurrent-same-key]', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(r, 'pre-commit', 'git add a && git commit -nqm inner');
    },
    [['commit', '-m', 'outer']],
  );
  expect(rifty).toEqual(git);
});

for (const [phase, args] of [
  ['pre-commit', []],
  ['pre-commit', ['--amend']],
  ['commit-msg', []],
  ['commit-msg', ['--amend']],
] as const)
  it(`${phase} moves the work to a new branch on commit ${args.join(' ')}`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        hook(r, phase, 'git checkout -b side');
      },
      [['commit', '-m', 'outer', ...args]],
    );
    expect(git.head).toBe('ref: refs/heads/side\n');
    expect(rifty).toEqual(git);
  });

for (const phase of ['prepare-commit-msg', 'commit-msg'])
  for (const args of [[], ['--amend']])
    it(`a commit in ${phase} moves HEAD on commit ${args} [fault: concurrent-same-key]`, async () => {
      const { git, rifty } = await session(
        (r) => {
          changes(r);
          hook(
            r,
            phase,
            'case "$(cat "$1")" in outer*) git commit --allow-empty -nqm inner;; esac',
          );
        },
        [['commit', '-m', 'outer', ...args]],
      );
      expect(git.said).toMatchObject([{ code: 128 }]);
      expect(rifty).toEqual(git);
    });

// A plain commit holds no lock while its hooks run, in git too.
for (const phase of ['pre-commit', 'prepare-commit-msg', 'commit-msg'])
  for (const args of [[], ['--amend']])
    for (const from of ['', 'unset GIT_INDEX_FILE', 'GIT_INDEX_FILE=.git/index'])
      it(`a second commit in ${phase} of commit ${args}, ${from || 'nested'} [fault: concurrent-same-key]`, async () => {
        for (const second of ["-nqm ''", '--allow-empty -nqm second', '-qm bad']) {
          const { git, rifty } = await session(
            (r) => {
              changes(r);
              hook(r, 'commit-msg', 'if grep -q bad "$1"; then exit 1; fi');
              hook(
                r,
                phase,
                `if grep -q bad .git/COMMIT_EDITMSG; then exit 1; fi
if test -f .git/once; then exit 0; fi
echo >.git/once
${from}
git commit ${second} 2>.git/said
echo "second: $?"`,
              );
            },
            [
              ['commit', '-qm', 'first', ...args],
              ['log', '--format=%s'],
            ],
          );
          // With nothing to commit rifty prints the last line of git's status.
          const first = git.said[0] as { out: string };
          first.out = first.out.replace(/^[\s\S]*\n(?=.)/, '');
          expect(rifty, second).toEqual(git);
        }
      });

it('the whole .git is replaced by its copy during a hook', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(r, 'pre-commit', 'cp -r .git copy; rm -rf .git; mv copy .git');
    },
    [['commit', '-m', 'outer']],
  );
  expect(rifty).toEqual(git);
});

it('an inner commit of exactly the staged tree leaves nothing to commit', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(r, 'pre-commit', 'git commit -nqm inner');
    },
    [['commit', '-m', 'outer']],
  );
  expect(git.said).toMatchObject([
    { code: 1, out: expect.stringContaining('no changes added to commit') },
  ]);
  expect(rifty.said).toMatchObject([
    {
      code: 1,
      err: '',
      out: 'no changes added to commit (use "git add" and/or "git commit -a")\n',
    },
  ]);
  expect({ ...rifty, said: [] }).toEqual({ ...git, said: [] });
});

it('pre-commit runs even on an empty index and its add stays staged', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.write('a', 'new\n');
      hook(r, 'pre-commit', 'echo checked; git add a');
    },
    [['commit', '-m', 'outer']],
  );
  expect(git.said).toMatchObject([
    { code: 1, out: expect.stringContaining('no changes added to commit') },
  ]);
  expect(rifty.said).toMatchObject([
    {
      code: 1,
      err: 'checked\n',
      out: 'no changes added to commit (use "git add" and/or "git commit -a")\n',
    },
  ]);
  expect({ ...rifty, said: [] }).toEqual({ ...git, said: [] });
});

it('the first commit can stage a file from the hook', async () => {
  const { git, rifty } = await session(
    (r) => {
      r.rm('.git').git('init', '-q', '-b', 'main');
      hook(r, 'pre-commit', 'git add a');
    },
    [['commit', '-m', 'first', '--allow-empty']],
  );
  expect(rifty).toEqual(git);
});

it('a prepare hook installs commit-msg and pre-commit writes the -F file', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(r, 'pre-commit', 'echo title >subject');
      hook(r, 'prepare-commit-msg', 'mv .git/hooks/ready .git/hooks/commit-msg');
      hook(r, 'ready', 'echo suffix >>"$1"');
    },
    [['commit', '-F', 'subject']],
  );
  expect(rifty).toEqual(git);
});

for (const body of ['echo plain\n', '#!/not/an/interpreter\nexit 0\n']) {
  it(`executable hook: ${body.trim()}`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        r.write('.git/hooks/pre-commit', body).chmod('.git/hooks/pre-commit', 0o755);
      },
      [['commit', '-m', 'msg']],
    );
    expect(rifty).toEqual(git);
  });
}

it('a hook sees the author, stdin at EOF and both outputs on stderr', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(
        r,
        'pre-commit',
        'if read input; then exit 7; fi\necho "$GIT_AUTHOR_NAME <$GIT_AUTHOR_EMAIL> $GIT_AUTHOR_DATE"; echo err >&2',
      );
    },
    [['commit', '--author=Someone <someone@example.invalid>', '-m', 'msg']],
  );
  expect(rifty).toEqual(git);
});

for (const form of ['-a', '-i ../a', '../a', '--amend --only'])
  it(`a second commit ${form} in commit-msg shares the message, a third is refused`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        hook(
          r,
          'commit-msg',
          `unset GIT_INDEX_FILE; cd d; git commit --allow-empty -m '' ${form}; echo "second: $?"`,
        );
      },
      [
        ['commit', '-qm', 'first'],
        ['log', '--format=%s'],
      ],
      'd',
    );
    expect(git.said[0]).toMatchObject({ code: 1, err: expect.stringContaining('second: 128') });
    const said = git.said as { err: string }[];
    if (older)
      for (const line of said)
        line.err = line.err.replace(
          /repository, e\.g\.\n[\s\S]*?manually to continue\./,
          'repository, or the lock file may be stale',
        );
    expect(rifty).toEqual(git);
  });

it('reset --soft moves HEAD while the temporary index is held [fault: concurrent-same-key]', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      r.git('commit', '-qm', 'two');
      hook(r, 'pre-commit', 'unset GIT_INDEX_FILE; git reset --soft HEAD~1');
    },
    [['commit', '-qam', 'outer']],
  );
  expect(git.said[0]).toMatchObject({
    code: 128,
    err: expect.stringContaining("cannot lock ref 'HEAD'"),
  });
  expect(rifty).toEqual(git);
});

for (const args of [['-a'], ['a']]) {
  it(`the hook's stash create reads its own index (${args})`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        hook(
          r,
          'pre-commit',
          `set -e
echo fixed >a
git add a
echo later >a
saved=$(git stash create)
git show "$saved^2:a"
git show "$saved^2:b"`,
        );
      },
      [['commit', '-qm', 'outer', ...args]],
    );
    expect(git.said[0]).toMatchObject({
      code: 0,
      err: args[0] === '-a' ? 'fixed\ntwo\n' : 'fixed\none\n',
    });
    expect(rifty).toEqual(git);
  });
  it(`the hook backs up, resets and restores its own index (${args})`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        hook(
          r,
          'pre-commit',
          `set -e
echo fixed >a
git add a
echo later >a
saved=$(git stash create)
git stash store -q -m backup "$saved"
git reset --hard HEAD >/dev/null
cat a
git stash apply -q --index "$saved"
cat a
git show :a
git stash drop -q`,
        );
      },
      [
        ['commit', '-qm', 'outer', ...args],
        ['status', '--short'],
        ['stash', 'list'],
      ],
    );
    expect(git.said[0]).toMatchObject({ code: 0, err: 'one\nlater\nfixed\n' });
    expect(rifty).toEqual(git);
  });
  it(`nested commit takes the hook's index (${args})`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        hook(r, 'pre-commit', 'echo fixed >a && git add a && git commit -nqm inner');
      },
      [['commit', '-qm', 'outer', ...args]],
    );
    expect(git.said[0]).toMatchObject({
      code: 128,
      err: expect.stringContaining("cannot lock ref 'HEAD'"),
    });
    expect(rifty).toEqual(git);
  });
}

it('a linked .git directory passes its own index to the hook', async () => {
  const { git, rifty } = await session(
    (r) => {
      changes(r);
      hook(r, 'pre-commit', 'echo fixed >a && git add a');
      r.move('.git', 'store').link('store', '.git');
    },
    [['commit', '-qam', 'linked']],
  );
  expect(git.said[0]).toMatchObject({ code: 0 });
  // The .git directory under another name includes both implementations' object encodings.
  expect({ ...rifty, files: [] }).toEqual({ ...git, files: [] });
});

// git 2.53: these take no `index.lock`, whatever holds it.
for (const line of [
  'checkout -b topic',
  'switch -c topic',
  'switch --create topic',
  'stash drop',
  'stash clear',
  'stash store -m again $(cat .git/refs/stash)',
  'reset HEAD --soft',
  'reset --hard --soft',
  'branch topic',
  'tag one',
])
  it(`git ${line} beside the index of a commit -a goes on`, async () => {
    const { git, rifty } = await session(
      (r) => {
        r.write('a', 'kept\n').git('stash');
        changes(r);
        hook(r, 'pre-commit', `unset GIT_INDEX_FILE; git ${line} >/dev/null 2>&1; echo $?`);
      },
      [
        ['commit', '-qam', 'outer'],
        ['stash', 'list'],
      ],
    );
    expect(rifty).toEqual(git);
  });

// The code is 128 in git 2.56, 1 in 2.53 and here.
for (const line of [
  'stash create',
  'stash push -q',
  'stash apply',
  'stash apply --index',
  'stash pop -q',
  'stash pop --index',
])
  it(`git ${line} beside the index of a commit -a is refused and changes nothing`, async () => {
    const { git, rifty } = await session(
      (r) => {
        r.write('b', 'kept\n').git('add', 'b').git('stash');
        r.write('a', 'two\n');
        hook(
          r,
          'pre-commit',
          `unset GIT_INDEX_FILE; git ${line} 2>/dev/null || echo refused; exit 1`,
        );
      },
      [
        ['commit', '-qam', 'outer'],
        ['show', ':b'],
        ['status', '--short'],
        ['stash', 'list'],
      ],
    );
    expect(git.said[0]).toMatchObject({ err: expect.stringMatching(/refused\n$/) });
    expect(rifty).toEqual(git);
  });

for (const line of ['reset --soft --hard', 'reset --soft --mixed', 'checkout -b topic main'])
  it(`git ${line} beside the index of a commit -a is refused and changes nothing`, async () => {
    const { git, rifty } = await session(
      (r) => {
        changes(r);
        r.write('b', 'three\n');
        hook(r, 'pre-commit', `unset GIT_INDEX_FILE; git ${line} 2>/dev/null; echo $?; exit 1`);
      },
      [
        ['commit', '-qam', 'outer'],
        ['show', ':b'],
        ['status', '--short'],
      ],
    );
    expect(rifty).toEqual(git);
  });
