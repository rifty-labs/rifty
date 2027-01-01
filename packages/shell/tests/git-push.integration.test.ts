/** `git push` beside the host's git: the same lines, and what both repositories then hold. */
import { spawn } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { gitHttpBackend, gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, base, load, native, root, save, state } from './_host-git.ts';

const AVAILABLE = gitHttpBackendAvailable();
if (!AVAILABLE) console.warn('[git push] SKIPPED: git-http-backend unavailable');

let served: Awaited<ReturnType<typeof startGitServer>>;
beforeAll(async () => {
  served = await startGitServer(root);
  const repo = new Repo(base);
  repo.mkdir('.').git('init', '-q', '-b', 'main');
  repo.write('a', '1\n').git('add', '.').git('commit', '-qm', 'one');
  repo.git('tag', 'v1').git('tag', '-am', 'm', 'va');
  repo.write('a', '2\n').git('commit', '-qam', 'two');
  let last = 'main';
  for (const n of ['1', '2']) {
    last = native(base, ['commit-tree', '-p', last, '-m', n, 'main^{tree}']).out.trim();
    repo.git('update-ref', `refs/next/${n}`, last);
  }
  TAG = native(base, ['rev-parse', 'va']).out.trim();
  repo.git('init', '-q', '--bare', '-b', 'main', '../up.git');
  new Repo(join(root, 'up.git')).git('config', 'http.receivepack', 'true');
});
afterAll(() => new Promise<void>((resolve) => served.server.close(() => resolve())));

let TAG = '';
const quote = (arg: string): string => `'${arg.replaceAll("'", "'\\''")}'`;
const REFS = ['for-each-ref', '--format=%(refname) %(objectname)'];
let serial = 0;

/** `UP` in a line is the address of the remote `origin`. */
async function both(setup: (r: Repo, up: Repo) => unknown, lines: readonly string[][]) {
  const at = `p${serial++}`;
  const dir = join(root, at);
  const [host, back] = [join(dir, 'host'), join(dir, 'back')];
  const [up, sink] = [join(dir, 'up.git'), join(dir, 'sink.git')];
  cpSync(base, host, { recursive: true });
  cpSync(join(root, 'up.git'), up, { recursive: true });
  setup(new Repo(host).git('remote', 'add', 'origin', up), new Repo(up));
  cpSync(up, sink, { recursive: true });
  const url = `http://localhost:${served.port}/${at}/sink.git`;
  installMemoryFs();
  const config = join(host, '.git/config');
  const text = readFileSync(config, 'utf8');
  writeFileSync(config, text.replaceAll(up, url));
  load(host, '/r');
  writeFileSync(config, text);
  const shell = new Shell({ cwd: '/r', env: ENV });
  const said: Record<'git' | 'rifty', unknown[]> = { git: [], rifty: [] };
  const plain = (value: string): string => value.replaceAll(up, 'UP').replaceAll(url, 'UP');
  for (const line of lines) {
    // One pass: the address holds a random directory name, which may have `VA` in it.
    const to = (address: string) =>
      line.map((arg) => arg.replace(/UP|VA/g, (word) => (word === 'UP' ? address : TAG)));
    const git = native(host, to(up));
    // git prints its whole option table after the synopsis.
    const err = git.err.replace(/\n\n {4}-[\s\S]*$/, '\n');
    said.git.push({ line, code: git.code, out: plain(git.out), err: plain(err) });
    const run = await shell.run(`git ${to(url).map(quote).join(' ')}`);
    const [out, error] = [plain(run.stdout), plain(run.stderr)];
    said.rifty.push({ line, code: run.exitCode, out, err: error });
  }
  save('/r', back);
  writeFileSync(
    join(back, '.git/config'),
    readFileSync(join(back, '.git/config'), 'utf8').replaceAll(url, up),
  );
  // A key's place among the others says nothing.
  const settled = (at: string) => {
    const { config: text, ...rest } = state(at);
    return { ...rest, config: text.split('\n').sort() };
  };
  const pair = {
    git: { said: said.git, ...settled(host), there: native(up, REFS).out },
    rifty: { said: said.rifty, ...settled(back), there: native(sink, REFS).out },
  };
  rmSync(dir, { recursive: true, force: true });
  return pair;
}

const p = (...args: string[]): string[] => ['push', ...args];
/** The branch goes one or two commits on: `refs/next/*` wait in the repository. */
const [ONE, TWO] = ['1', '2'].map((n) => ['reset', '--soft', `refs/next/${n}`]) as [
  string[],
  string[],
];
const sent = (r: Repo): Repo => r.git('push', '-q', 'origin', 'main');
/** A commit on the remote's `branch` that this repository has not. */
const ahead = (up: Repo, branch = 'main'): unknown => {
  const oid = native(up.dir, ['commit-tree', '-p', branch, '-m', 'theirs', `${branch}^{tree}`]);
  return up.git('update-ref', `refs/heads/${branch}`, oid.out.trim());
};

const ROWS: Record<string, [setup: (r: Repo, up: Repo) => unknown, lines: string[][]]> = {
  'a new branch, then the same again': [
    (r) => r,
    [p('origin', 'main'), p('origin', 'main'), p('-v', 'origin', 'main')],
  ],
  'a branch that moved on': [
    (r) => sent(r),
    [ONE, p('-v', 'origin', 'main'), TWO, p('origin', 'main')],
  ],
  '--porcelain': [
    (r) => r,
    [
      p('origin', 'main', '--verbose', '--porcelain'),
      p('--porcelain', 'origin', 'main'),
      ONE,
      p('--porcelain', 'origin', 'main', 'main:refs/heads/z', 'HEAD:y', 'v1', 'va'),
      p('--porcelain', 'origin', ':z'),
    ],
  ],
  'several refs: what the remote has first, by name': [
    (r) => sent(r.git('branch', 'side')),
    [p('origin', 'side', 'main', '-v'), ONE, p('origin', 'va', 'HEAD:new', 'main')],
  ],
  '--tags alone and beside a branch': [
    (r) => r,
    [p('origin', '--tags'), p('origin', '--tags', '-v'), p('origin', 'main', '--tags')],
  ],
  'a rewritten branch': [
    (r) => sent(r).git('commit', '-q', '--amend', '-m', 'new'),
    [
      p('origin', 'main'),
      p('--porcelain', '-v', 'origin', 'main'),
      p('-q', 'origin', 'main'),
      p('origin', 'main', 'main:other'),
      p('-f', 'origin', 'main'),
    ],
  ],
  'a rewritten branch, forced by +': [
    (r) => sent(r).git('commit', '-q', '--amend', '-m', 'new'),
    [p('origin', '+main', '--porcelain')],
  ],
  'a rewritten branch that is not checked out': [
    (r) => sent(r).git('commit', '-q', '--amend', '-m', 'new').git('checkout', '-qb', 'side'),
    [p('origin', 'main')],
  ],
  'the remote has more, not fetched': [
    (r, up) => {
      sent(r);
      ahead(up);
    },
    [p('origin', 'main'), ONE, p('--porcelain', 'origin', 'main'), p('-f', 'origin', 'main')],
  ],
  'a tag that moved': [
    (r) => r.git('push', '-q', 'origin', 'v1').git('tag', '-f', 'v1'),
    [p('origin', 'v1'), p('origin', '--tags'), p('-f', 'origin', 'tag', 'v1')],
  ],
  deletions: [
    (r) => r.git('push', '-q', 'origin', 'main', 'main:x', 'main:y', 'v1'),
    [
      p('origin', ':x'),
      p('origin', '-d', 'y', 'nope'),
      p('origin', '--delete', 'refs/heads/y', 'v1'),
      p('--delete', 'origin'),
      p('origin', '-d', 'a:b'),
      p('origin', '-d', 'y', '--tags'),
    ],
  ],
  '-u': [
    (r) => r,
    [
      p('-u', 'origin', 'main'),
      p('-u', 'origin', 'main', 'v1', '--porcelain'),
      p('-u', '-q', 'origin', 'main:other'),
      p(),
      p('--dry-run', '-u', 'origin', 'main:third'),
    ],
  ],
  '-u to an address': [
    (r) => r.git('remote', 'remove', 'origin'),
    [p('-u', 'UP', 'main'), p('-n', '-u', 'UP', 'main')],
  ],
  '-u HEAD on another branch': [
    (r) => r.git('checkout', '-qb', 'a/b'),
    [p('-u', 'origin', 'HEAD')],
  ],
  '-u for branches whose names read as keys of another': [
    (r) => r.git('branch', 'main.remote').git('branch', 'main.merge'),
    [p('-u', 'origin', 'main', 'main.remote', 'main.merge'), p(), p('-n', '-v')],
  ],
  'a branch named as a key of another does not send it elsewhere': [
    (r, up) =>
      r
        .git('remote', 'add', 'fork', up.dir)
        .git('config', 'push.default', 'current')
        .git('config', 'branch.main.remote', 'fork')
        .git('config', 'branch.main.remote.remote', 'origin'),
    [p('--porcelain', '-v')],
  ],
  'the object of a tag on a branch the remote has': [
    (r) =>
      r
        .git('push', '-q', 'origin', 'v1:refs/heads/x')
        .git('commit', '-q', '--allow-empty', '-m', 'on'),
    [p('origin', 'main', 'va:refs/heads/x')],
  ],
  'with no upstream': [(r) => sent(r), [p(), p('origin')]],
  'with an upstream of another name': [
    (r) =>
      r
        .git('push', '-q', '-u', 'origin', 'main')
        .git('checkout', '-q', '-b', 'b', '--track', 'origin/main'),
    [p()],
  ],
  'to a remote that is not the upstream': [
    (r, up) => r.git('push', '-q', '-u', 'origin', 'main').git('remote', 'add', 'two', up.dir),
    [ONE, p('two')],
  ],
  'the only remote is not origin': [
    (r) => r.git('remote', 'rename', 'origin', 'up'),
    [p(), p('up'), p('up', 'main')],
  ],
  'push.default=upstream': [
    (r) =>
      r
        .git('push', '-q', '-u', 'origin', 'main')
        .git('checkout', '-qb', 'f', '--track', 'origin/main')
        .git('config', 'push.default', 'upstream'),
    [
      p('origin', 'HEAD'),
      p('origin', '+f'),
      p('origin', 'f:q'),
      ONE,
      p('origin', 'refs/heads/f'),
      ['config', 'branch.v1.merge', 'refs/heads/main'],
      ['config', 'branch.1.merge', 'refs/heads/main'],
      p('origin', 'v1'),
      TWO,
      p(),
      p('UP'),
    ],
  ],
  'one destination named twice, and a tag beside --tags': [
    (r) => r,
    [
      p('origin', 'main:x', 'va:x'),
      p('origin', 'main:refs/heads/x', 'main:refs/heads/x'),
      p('origin', 'main:refs/tags/v1', '--tags'),
      p('origin', ':refs/tags/v1', '--tags'),
      p('--porcelain', 'origin', ':refs/heads/nowhere'),
    ],
  ],
  '@ is HEAD, a tag goes to a tag, no repository': [
    (r) => r,
    [p('origin', '@'), p('origin', '@:q', 'v1:x'), p('', 'main')],
  ],
  'push.default=current, nothing and matching': [
    (r) => r.git('checkout', '-qb', 'f'),
    [
      ['config', 'push.default', 'current'],
      p(),
      ['config', 'push.default', 'nothing'],
      p(),
      p('origin', 'f'),
      ['config', 'push.default', 'matching'],
      p('origin', 'main'),
      p('--tags'),
    ],
  ],
  'push.autoSetupRemote': [
    (r) => r.git('config', 'push.autoSetupRemote', 'true').git('checkout', '-qb', 'f'),
    [p('-n'), p('origin', 'f'), p(), ONE, p('origin')],
  ],
  'two upstreams': [
    (r) =>
      r
        .git('push', '-q', '-u', 'origin', 'main')
        .git('config', '--add', 'branch.main.merge', 'refs/heads/two'),
    [p()],
  ],
  'the remote the branch or the configuration names for pushes': [
    (r, up) =>
      r
        .git('remote', 'add', 'two', up.dir)
        .git('remote', 'add', 'three', up.dir)
        .git('config', 'remote.pushDefault', 'two'),
    [p(), ['config', 'branch.main.pushRemote', 'three'], ONE, p()],
  ],
  'branch.<name>.pushRemote in .git/config.worktree, beside the push lines of origin': [
    (r, up) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'extensions.worktreeConfig', 'true');
      r.write('.git/config.worktree', '[branch "main"]\n\tpushRemote = fork\n');
    },
    [p(), ['config', 'extensions.worktreeConfig', 'false'], ONE, p()],
  ],
  'branch.<name>.pushRemote in a file [include] names, beside the push lines of origin': [
    (r, up) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'include.path', 'extra');
      r.write('.git/extra', '[branch "main"]\n\tpushRemote = fork\n');
    },
    [p(), p('-u'), ['config', 'include.path', 'none'], ONE, p()],
  ],
  'remote.pushDefault in a file [includeIf "gitdir:…"] names': [
    (r, up) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'includeIf.gitdir:.git.path', 'extra');
      r.git('config', 'includeIf.gitdir:elsewhere/.path', 'other');
      r.write('.git/extra', '[remote]\n\tpushDefault = fork\n');
      r.write('.git/other', '[remote]\n\tpushDefault = origin\n');
    },
    [p()],
  ],
  'branch.<name>.pushRemote in a file [includeIf "onbranch:…"] names, on that branch and another': [
    (r, up) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'includeIf.onbranch:main.path', 'extra');
      r.write('.git/extra', '[remote]\n\tpushDefault = fork\n');
    },
    [p(), ['checkout', '-b', 'side'], ONE, p()],
  ],
  'remote.pushDefault in files [includeIf "hasconfig:remote.*.url:…"] names': [
    (r, up) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'includeIf.hasconfig:remote.*.url:**.path', 'extra');
      r.git('config', 'includeIf.hasconfig:remote.*.url:nothing.path', 'other');
      r.write('.git/extra', '[remote]\n\tpushDefault = fork\n');
      r.write('.git/other', '[remote]\n\tpushDefault = origin\n');
    },
    [p()],
  ],
  'extensions.worktreeConfig without core.repositoryformatversion, which git does not go by': [
    (r, up) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'extensions.worktreeConfig', 'true');
      r.git('config', '--unset', 'core.repositoryformatversion');
      r.write('.git/config.worktree', '[branch "main"]\n\tpushRemote = fork\n');
    },
    [p()],
  ],
  'an empty url takes back those before it': [
    (r, up) => {
      r.git('config', 'extensions.worktreeConfig', 'true');
      r.git('config', '--add', 'remote.origin.url', '');
      r.git('config', '--add', 'remote.origin.url', up.dir);
      r.write('.git/config.worktree', '[remote "gone"]\n\turl = /x\n\turl =\n');
    },
    [p('origin', 'main'), p('gone', 'main')],
  ],
  'an empty pushurl takes back those before it': [
    (r, up) => {
      r.git('config', 'remote.origin.pushurl', '/nowhere');
      r.git('config', '--add', 'remote.origin.pushurl', '');
      r.git('config', 'remote.other.fetch', '+refs/heads/*:refs/remotes/other/*');
      r.git('config', 'remote.other.pushurl', '/nowhere');
      r.git('config', '--add', 'remote.other.pushurl', '');
      r.git('config', '--add', 'remote.other.pushurl', up.dir);
    },
    [p('origin', 'main'), p('other', 'main:other')],
  ],
  'the address a remote has for pushes': [
    (r, up) =>
      r.git('config', 'remote.origin.url', '/x').git('config', 'remote.origin.pushurl', up.dir),
    [p('origin', 'main')],
  ],
  'a detached HEAD': [
    (r) => r.git('checkout', '-q', '--detach'),
    [p(), p('origin', 'HEAD'), p('origin', 'HEAD:refs/heads/k')],
  ],
  'a remote there is not': [(r) => r, [p('nowhere', 'main')]],
  'an address no remote has': [
    (r) =>
      r
        .git('update-ref', 'refs/remotes/origin/main', 'main~1')
        .git('remote', 'rename', 'origin', 'x')
        .git('config', 'remote.x.url', '/x'),
    [p('UP', 'main', 'main:new', 'main:refs/tags/t'), p('-v', 'UP', 'main:z')],
  ],
  '--dry-run': [
    (r) => sent(r),
    [ONE, p('--dry-run', 'origin', 'main', 'main:q'), p('-n', '-v', 'origin', 'v1')],
  ],
  'refspecs that name nothing or two things': [
    (r) =>
      r
        .git('branch', 'same')
        .git('tag', 'same')
        .git('push', '-q', 'origin', 'main:refs/heads/t', 'main:refs/tags/t'),
    [
      p('origin', 'nope'),
      p('origin', 'main', 'nope'),
      p('origin', 'same'),
      p('origin', 'main~1:t'),
      p('origin', 'main~1:older'),
      p('origin', 'main~1:refs/heads/older'),
      p('origin', 'main:older'),
      p('origin', ''),
      p('origin', 'heads/main:zz'),
    ],
  ],
  'what the remote refuses': [
    (r, up) => {
      sent(r);
      up.git('config', 'receive.denyDeletes', 'true');
      up.write('hooks/update', '#!/bin/sh\necho no thanks >&2\nexit 1\n').chmod(
        'hooks/update',
        0o755,
      );
    },
    [p('origin', ':main'), p('--porcelain', 'origin', 'main:new', 'v1')],
  ],
  'remote.<name>.push places what is named alone, not HEAD': [
    (r) =>
      r
        .git('config', 'remote.origin.push', 'HEAD:refs/for/main')
        .git('config', '--add', 'remote.origin.push', '+refs/heads/main:refs/x/main')
        .git('config', '--add', 'remote.origin.push', 'refs/tags/v1')
        .git('config', '--add', 'remote.origin.push', 'refs/tags/va:refs/tags/vb')
        .git('config', '--add', 'remote.origin.push', 'mean:short')
        .git('branch', 'mean')
        .git('branch', 'm'),
    [
      p('origin', 'HEAD'),
      p('origin', 'main'),
      p('origin', 'refs/heads/main'),
      p('origin', '+main'),
      p('origin', 'main:y'),
      p('origin', 'mean', 'm'),
      p('origin', 'v1', 'va'),
      p('origin', 'tag', 'va'),
      p('-d', 'origin', 'tag', 'va'),
      p('-d', 'origin', 'main'),
    ],
  ],
  'remote.<name>.push is what goes when nothing is named': [
    (r) =>
      r
        .git('config', 'push.default', 'matching')
        .git('config', 'remote.origin.push', 'HEAD:refs/for/main')
        .git('config', '--add', 'remote.origin.push', 'v1'),
    [p(), p('origin'), p('--tags'), p('-u')],
  ],
  'remote.<name>.push goes before the upstream': [
    (r) =>
      r
        .git('config', 'push.default', 'upstream')
        .git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/x')
        .git('config', 'branch.main.remote', 'origin')
        .git('config', 'branch.main.merge', 'refs/heads/y'),
    [p('origin', 'main'), p()],
  ],
  'push.default=upstream and a branch with two upstreams': [
    (r) =>
      r
        .git('config', 'push.default', 'upstream')
        .git('config', 'branch.main.remote', 'origin')
        .git('config', 'branch.main.merge', 'refs/heads/x')
        .git('config', '--add', 'branch.main.merge', 'refs/heads/y'),
    [p('origin', 'main'), p()],
  ],
  'a branch the remote has already is noted as there': [
    (r) =>
      r.git('push', '-q', 'origin', 'main').git('update-ref', '-d', 'refs/remotes/origin/main'),
    [p('origin', 'main')],
  ],
  '-q beside a refusal': [
    (r) => r.git('push', '-q', 'origin', 'v1').git('tag', '-f', 'v1'),
    [p('-q', 'origin', 'main', 'v1')],
  ],
  'the last colon parts a refspec': [(r) => r, [p('origin', 'nope:a:x')]],
  'a commit without a name needs a destination': [
    (r) => r,
    [p('origin', 'main~1'), p('origin', '+main~1')],
  ],
  'remote.<name>.push has no say for a name of two refs': [
    (r) => r.git('tag', 'main').git('config', 'remote.origin.push', 'refs/heads/main:x'),
    [p('origin', 'main'), p('origin', 'heads/main'), p('origin', 'refs/heads/main')],
  ],
  'a branch refused on a published tag does not stop --tags': [
    (r) => r.git('push', '-q', 'origin', 'v1'),
    [p('origin', 'main:v1', '--tags')],
  ],
  'a mirror of 00 is none': [
    (r) => r.git('config', 'remote.origin.mirror', '00'),
    [p('origin', 'main')],
  ],
  'a server that takes no rewritten branch: -f is refused, without the advice to pull': [
    (r, up) => {
      sent(r).git('commit', '-q', '--amend', '-m', 'new');
      up.git('config', 'receive.denyNonFastForwards', 'true');
    },
    [p('-f', 'origin', 'main')],
  ],
  'a deleted branch leaves no packed tracking ref': [
    (r) => r.git('push', '-q', 'origin', 'main', 'main:x').git('pack-refs', '--all'),
    [p('origin', '-d', 'x')],
  ],
  'a branch where a deleted one had its directory': [
    (r) => r.git('checkout', '-qb', 'f'),
    [p('origin', 'main:f/x'), p('-d', 'origin', 'f/x'), p('-u', 'origin', 'f'), p()],
  ],
  'an annotated tag named by its id stays a tag': [(r) => r, [p('origin', 'VA:refs/tags/renamed')]],
  'push.default=upstream and a branch with no remote of its own': [
    (r) =>
      r
        .git('config', 'push.default', 'upstream')
        .git('config', 'branch.main.merge', 'refs/heads/other'),
    [p('origin', 'main')],
  ],
  'a branch where the server has a directory': [
    (r) => r.git('push', '-q', 'origin', 'main:f/x').git('branch', 'f'),
    [p('origin', 'main', 'f'), p('--porcelain', 'origin', 'f')],
  ],
  'a branch the server has, where a deleted one had its directory here': [
    (r, up) => {
      up.git('fetch', '-q', r.dir, 'main:f');
      r.git('branch', 'f').mkdir('.git/refs/remotes/origin/f');
    },
    [p('-u', 'origin', 'f')],
  ],
  'a refused branch with shallow in its name': [
    (r, up) => {
      r.git('branch', 'fix/shallow-copy');
      up.write('hooks/update', '#!/bin/sh\ntest "$1" = refs/heads/main\n').chmod(
        'hooks/update',
        0o755,
      );
    },
    [p('origin', 'main', 'fix/shallow-copy')],
  ],
  'a destination that is no name': [
    (r) => r,
    [p('origin', 'main:b..d'), p('origin', 'main:refs/heads/a b'), p('origin', 'main:main/')],
  ],
  'tag without a name is no branch': [
    (r) => r.git('push', '-q', 'origin', 'main:refs/heads/tag'),
    [p('-d', 'origin', 'tag'), p('origin', 'main', 'tag')],
  ],
  'a remote-tracking ref as the source': [
    (r) => sent(r),
    [p('--porcelain', 'origin', 'origin/main:refs/heads/other'), p('origin', 'origin/main')],
  ],
  'a lightweight tag sent to a branch is tracked': [(r) => r, [p('origin', 'v1:refs/heads/x')]],
  'options git does not have': [(r) => r, [p('--nope'), p('-Z')]],
};

describe.skipIf(!AVAILABLE)('git push beside git', () => {
  for (const [name, [setup, lines]] of Object.entries(ROWS)) {
    it(name, async () => {
      const { git, rifty } = await both(setup, lines);
      expect(rifty).toEqual(git);
    });
  }

  // What git tells of the refs it brings, rifty does not.
  it.each<[string, (r: Repo, up: Repo) => unknown]>([
    [
      'the first, before one of .git/config.worktree',
      (r) => {
        r.git('config', 'extensions.worktreeConfig', 'true');
        r.write('.git/config.worktree', '[remote "origin"]\n\turl = /nowhere\n');
      },
    ],
    [
      'an empty one takes back those before it',
      (r, up) => {
        r.git('config', 'remote.origin.url', '/nowhere');
        r.git('config', '--add', 'remote.origin.url', '');
        r.git('config', '--add', 'remote.origin.url', up.dir);
      },
    ],
  ])('fetch from a remote with several urls: %s', async (_, urls) => {
    const setup = (r: Repo, up: Repo) => {
      sent(r);
      ahead(up);
      urls(r, up);
    };
    const { git, rifty } = await both(setup, [
      ['ls-remote', 'origin'],
      ['fetch'],
      ['fetch', 'origin'],
    ]);
    const brought = ({ said, refs }: typeof git) => ({
      said: said.map((line) => ({ ...(line as object), err: undefined })),
      refs,
    });
    expect(brought(rifty)).toEqual(brought(git));
  });

  // git also says `error: key does not contain a section` for it, which rifty does not.
  it('a pushRemote before any header of .git/config.worktree is in no section', async () => {
    const setup = (r: Repo, up: Repo) => {
      r.git('remote', 'add', 'fork', up.dir).git('config', 'push.default', 'current');
      r.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/live');
      r.git('config', 'extensions.worktreeConfig', 'true');
      const config = join(r.dir, '.git/config');
      writeFileSync(config, `${readFileSync(config, 'utf8')}[branch "main"]\n`);
      r.write('.git/config.worktree', 'pushRemote = fork\n');
    };
    const { git, rifty } = await both(setup, [p()]);
    const sent = ({ refs, there }: typeof git) => ({ refs, there });
    expect(sent(rifty)).toEqual(sent(git));
  });

  it.each([
    ['main', 'main -> main'],
    ['+main', 'main -> main'],
    [':main', 'main'],
  ])(
    '%s: what others push while the refs are read stays [fault: remote-moves]',
    async (spec, row) => {
      const dir = join(root, `race${serial++}`);
      cpSync(join(root, 'up.git'), join(dir, 'up.git'), { recursive: true });
      cpSync(base, join(dir, 'host'), { recursive: true });
      const [up, host] = [new Repo(join(dir, 'up.git')), new Repo(join(dir, 'host'))];
      host.git('push', '-q', up.dir, 'main').git(...ONE);
      let asked = 0;
      const { server, port } = await startGitServer(dir, (env) => {
        if (env.REQUEST_METHOD === 'GET' && ++asked === 2) ahead(up);
        return gitHttpBackend(env);
      });
      try {
        installMemoryFs();
        load(host.dir, '/r');
        const shell = new Shell({ cwd: '/r', env: ENV });
        const run = await shell.run(`git push http://localhost:${port}/up.git ${spec}`);
        expect(asked).toBe(2);
        expect([run.exitCode, run.stderr]).toEqual([
          1,
          expect.stringContaining(` ! [rejected]        ${row} (fetch first)\n`),
        ]);
        expect(native(up.dir, ['log', '-1', '--format=%s', 'main']).out).toBe('theirs\n');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  );

  it('what arrived before the server failed is said and followed [fault: lossy-aggregate]', async () => {
    const dir = join(root, `stop${serial++}`);
    cpSync(join(root, 'up.git'), join(dir, 'up.git'), { recursive: true });
    cpSync(base, join(dir, 'host'), { recursive: true });
    let sends = 0;
    const { server, port } = await startGitServer(dir, (env) =>
      env.REQUEST_METHOD === 'POST' && ++sends === 2
        ? { cgi: spawn('printf', ['Status: 502 Bad Gateway\\r\\n\\r\\n']) }
        : gitHttpBackend(env),
    );
    const url = `http://localhost:${port}/up.git`;
    new Repo(join(dir, 'host')).git('remote', 'add', 'origin', url);
    try {
      installMemoryFs();
      load(join(dir, 'host'), '/r');
      const shell = new Shell({ cwd: '/r', env: ENV });
      const run = await shell.run('git push -q -u origin main main:side v1');
      expect([run.exitCode, run.stderr]).toEqual([
        128,
        `To ${url}\n * [new branch]      main -> main\nHTTP Error: 502 Bad Gateway\n`,
      ]);
      expect(native(join(dir, 'up.git'), REFS).out).toMatch(/^refs\/heads\/main \w+\n$/);
      const bare = await shell.run('git push');
      expect([bare.exitCode, bare.stderr]).toEqual([0, 'Everything up-to-date\n']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('a branch moved while another is sent goes as it was judged [fault: torn-state]', async () => {
    const dir = join(root, `moved${serial++}`);
    cpSync(join(root, 'up.git'), join(dir, 'up.git'), { recursive: true });
    cpSync(base, join(dir, 'host'), { recursive: true });
    const up = new Repo(join(dir, 'up.git'));
    new Repo(join(dir, 'host')).git('push', '-q', up.dir, 'main', 'main:a').git(...ONE);
    const early = native(base, ['rev-parse', 'main~1']).out;
    let sends = 0;
    const { server, port } = await startGitServer(dir, (env) => {
      if (env.REQUEST_METHOD === 'POST' && ++sends === 1)
        syncMirror().writeFileSync('/r/.git/refs/heads/main', Buffer.from(early));
      return gitHttpBackend(env);
    });
    try {
      installMemoryFs();
      load(join(dir, 'host'), '/r');
      const shell = new Shell({ cwd: '/r', env: ENV });
      const run = await shell.run(`git push http://localhost:${port}/up.git main:a main`);
      expect(run.exitCode).toBe(0);
      expect(sends).toBe(2);
      expect(native(up.dir, ['rev-parse', 'main']).out).toBe(
        native(base, ['rev-parse', 'refs/next/1']).out,
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('an id no object has is nothing to send', async () => {
    const { rifty } = await both((r) => r, [p('origin', 'main', `${'1'.repeat(40)}:refs/heads/x`)]);
    expect(rifty.there).toBe('');
    expect(rifty.said).toMatchObject([{ code: 1, err: expect.stringContaining('match any') }]);
  });

  it('every ref is judged before the first one goes', async () => {
    const { rifty } = await both(
      (r) =>
        r
          .git('push', '-q', 'origin', 'main:a', 'main:b')
          .git('tag', '-am', 'n', 'v2', 'main^{tree}'),
      [ONE, p('-u', 'origin', 'main:a', 'v2:b')],
    );
    expect(rifty.said[1]).toMatchObject({
      code: 128,
      out: '',
      err: expect.stringContaining('tree'),
    });
    const [a, b] = rifty.there.split('\n').map((line) => line.split(' ')[1]);
    expect(a).toBe(b);
  });

  it.each([
    ['push.autoSetupRemote', 'maybe'],
    ['remote.origin.mirror', 'tru'],
  ])('%s=%s is no yes or no: nothing is sent', async (key, value) => {
    const { git, rifty } = await both((r) => r.git('config', key, value), [p()]);
    expect(rifty.there).toBe('');
    expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining(value) }]);
    expect(git.there).toBe('');
  });

  it.each([
    [['-u', 'origin', 'HEAD'], []],
    [[], ['push.autoSetupRemote', 'true']],
  ])('push %j: a branch with a quote in its name is followed', async (args, config) => {
    const { git, rifty } = await both(
      (r) => {
        r.git('checkout', '-qb', 'a"b');
        if (config.length > 0) r.git('config', ...config);
      },
      [p(...args), p()],
    );
    expect(rifty).toEqual(git);
  });

  it.each([
    [['push.default', 'matching'], p(), 'git.push.default=matching'],
    [['push.default', 'odd'], p('origin', 'main'), 'git.push.default=odd'],
    [['remote.origin.push', '^refs/heads/x'], p('origin', 'main'), 'git.push.wildcard-refspec'],
    [['remote.origin.push', 'refs/heads/*:refs/x/*'], p(), 'git.push.wildcard-refspec'],
    [['remote.origin.push', 'refs/heads/*:x'], p('origin', 'main'), 'git.push.wildcard-refspec'],
    [['push.followTags', 'true'], p('origin', 'main'), 'git.push.followTags'],
    [['remote.origin.mirror', 'true'], p(), 'git.push.remote.mirror'],
    [['--add', 'remote.origin.pushurl', '/y'], p('origin', 'main'), 'git.push.remote.urls'],
  ])('%s: refused by name, nothing is sent', async (config, line, name) => {
    const { rifty } = await both(
      (r, up) => r.git('config', 'remote.origin.pushurl', up.dir).git('config', ...config),
      [line],
    );
    expect(rifty.there).toBe('');
    expect(rifty.said).toMatchObject([{ code: 128, err: expect.stringContaining(name) }]);
  });

  // Readings of git 2.53.0; 2.56.1, which CI has, says more in the first and tracks in the second.
  it('nowhere to push', async () => {
    const { rifty } = await both((r) => r.git('remote', 'remove', 'origin'), [p()]);
    expect(rifty.said).toMatchObject([
      {
        code: 128,
        out: '',
        err: 'fatal: No configured push destination.\nEither specify the URL from the command-line or configure a remote repository using\n\n    git remote add <name> <url>\n\nand then push using the remote name\n\n    git push <name>\n\n',
      },
    ]);
  });

  it('an address a remote has: its tracking refs stay', async () => {
    const { rifty } = await both(
      (r) => r.git('update-ref', 'refs/remotes/origin/old', 'main~1'),
      [p('UP', 'main', 'main:refs/tags/t', 'main:refs/heads/old')],
    );
    expect(rifty.said).toMatchObject([{ code: 0 }]);
    const oid = (ref: string) => native(base, ['rev-parse', ref]).out.trim();
    expect(rifty.refs.match(/^refs\/remotes.*$/gm)).toEqual([
      `refs/remotes/origin/old ${oid('main~1')} `,
    ]);
    expect(rifty.there.split('\n').filter(Boolean)).toEqual(
      ['heads/main', 'heads/old', 'tags/t'].map((ref) => `refs/${ref} ${oid('main')}`),
    );
  });

  // Reading: git 2.53.0 against `git http-backend`, `git push -v http://u:secret@…`, 2026-12-24.
  it('prints an address without its name and password', async () => {
    const { rifty } = await both(
      (r) => r,
      [
        [
          'config',
          'remote.origin.url',
          `http://u:secret@localhost:${served.port}/p${serial}/sink.git`,
        ],
        p('-v', 'origin', 'main'),
      ],
    );
    expect(rifty.said[1]).toMatchObject({
      code: 0,
      err: expect.stringMatching(/^Pushing to UP\nTo UP\n \* \[new branch\] /),
    });
  });

  // git cuts at the first `@` too, and then refuses the address: `URL rejected: Bad hostname`.
  it('prints nothing of a password with an @ in it', async () => {
    const { rifty } = await both(
      (r) => r,
      [
        [
          'config',
          'remote.origin.url',
          `http://u:sec@ret@localhost:${served.port}/p${serial}/sink.git`,
        ],
        p('-v', 'origin', 'main'),
        p('origin', 'main~:main'),
      ],
    );
    expect(JSON.stringify(rifty.said.slice(1))).not.toMatch(/sec|ret@/);
    expect(rifty.said.slice(1)).toMatchObject([
      { code: 0, err: expect.stringMatching(/^Pushing to UP\nTo UP\n/) },
      { code: 1, err: expect.stringContaining("error: failed to push some refs to 'UP'") },
    ]);
  });

  // git shows both.
  it('prints no password in its advice, nor in what the server says of an address', async () => {
    const url = `http://u:secret@localhost:${served.port}/p${serial}/sink.git`;
    const { rifty } = await both(
      (r) => {
        const hook = `#!/bin/sh\necho got ${url}\nexit 1\n`;
        r.write('../sink.git/hooks/pre-receive', hook);
        r.chmod('../sink.git/hooks/pre-receive', 0o755);
      },
      [
        p(url, 'main'),
        ['checkout', '--detach'],
        p(url),
        ['config', 'push.default', 'upstream'],
        ['checkout', 'main'],
        p(url),
      ],
    );
    const said = rifty.said as { out: string; err: string }[];
    expect(said.map(({ out, err }) => out + err).join()).not.toContain('secret');
    expect(said[0]?.err).toMatch(/^remote: got UP/);
    expect(said[2]?.err).toContain('git push UP HEAD:<name-of-remote-branch>');
    expect(said[5]?.err).toContain("You are pushing to remote 'UP'");
  });

  const pre = (r: Repo, body: string) =>
    r.write('.git/hooks/pre-push', `#!/bin/sh\n${body}\n`).chmod('.git/hooks/pre-push', 0o755);
  const show = 'echo "$1 $2"\necho ran >&2\ncat';
  it('pre-push receives the remote and updates once, including an empty input', async () => {
    const { git, rifty } = await both(
      (r) => pre(r, show),
      [
        p('-q', '--no-verify', 'origin', 'main:x'),
        p('-q', '-n', 'origin', 'main'),
        p('-q', 'origin', 'main', '--tags'),
        p('origin', 'main'),
        ONE,
        p('-q', 'origin', 'main', 'HEAD:another', 'main~1:refs/heads/prev'),
        p('-q', 'origin', '--delete', 'x', 'another'),
        p('origin', 'main~1:main'),
        p('-q', '--force', 'origin', 'main~1:main'),
        // git 2.56 moves refs/remotes/origin/main after a push to this address, 2.53 does not.
        p('-q', '-n', 'UP', 'main:main'),
      ],
    );
    expect(git.said[1]).toMatchObject({
      out: expect.stringMatching(/^origin UP\nrefs\/heads\/main /),
      err: 'ran\n',
    });
    expect(git.said.at(-1)).toMatchObject({ out: expect.stringMatching(/^UP UP\n/) });
    expect(rifty).toEqual(git);
  });
  it('pre-push failure prevents -u, including --dry-run and --porcelain', async () => {
    const { git, rifty } = await both(
      (r) => pre(r, `${show}\nexit 3`),
      [
        p('-u', 'origin', 'main', '--tags'),
        p('--dry-run', 'origin', 'main'),
        p('--porcelain', 'origin', 'main'),
      ],
    );
    expect(git.there).toBe('');
    expect(git.said[0]).toMatchObject({
      code: 1,
      err: "ran\nerror: failed to push some refs to 'UP'\n",
    });
    expect(rifty).toEqual(git);
  });
  it('a pre-push hook sees rejected tags and a remote commit missing locally', async () => {
    const { git, rifty } = await both(
      (r, up) => {
        sent(r).git('push', '-q', 'origin', 'v1').git('tag', '-f', 'v1', 'main');
        ahead(up);
        pre(r, show);
      },
      [p('origin', 'main', '--tags')],
    );
    expect(git.said[0]).toMatchObject({ out: expect.stringContaining('refs/tags/v1') });
    expect(rifty).toEqual(git);
  });

  it('pre-push without the executable bit gives the hint after discovery', async () => {
    const { git, rifty } = await both(
      (r) =>
        r.write('.git/hooks/pre-push', '#!/bin/sh\nexit 3\n').chmod('.git/hooks/pre-push', 0o644),
      [
        p('-q', 'origin', 'main'),
        p('-q', '--no-verify', 'origin', 'main'),
        ['config', 'advice.ignoredHook', 'false'],
        p('-q', 'origin', 'main'),
      ],
    );
    expect(git.said[0]).toMatchObject({ err: expect.stringContaining('not set as executable') });
    expect(rifty).toEqual(git);
  });

  // `$(…)` without `set -e` takes no status: the check holds only if the verb answers (A15).
  // git's pre-push.sample, `zero` written out: the sample's own needs `hash-object` and `tr`.
  const sample = `zero=${'0'.repeat(40)}
while read local_ref local_oid remote_ref remote_oid; do
  if test "$local_oid" != "$zero"; then
    if test "$remote_oid" = "$zero"; then range="$local_oid"; else range="$remote_oid..$local_oid"; fi
    commit=$(git rev-list -n 1 --grep '^WIP' "$range")
    if test -n "$commit"; then echo >&2 "Found WIP commit in $local_ref, not pushing"; exit 1; fi
  fi
done`;
  it('the pre-push.sample check stops a WIP commit, on a branch that moved and a new one', async () => {
    const wip = ['commit', '--allow-empty', '-qm', 'WIP half done'];
    const { git, rifty } = await both(
      (r) => pre(sent(r), sample),
      [ONE, p('origin', 'main'), wip, p('origin', 'main'), p('origin', 'main:fresh')],
    );
    expect(git.said.map((said) => (said as { code: number }).code)).toEqual([0, 0, 0, 1, 1]);
    expect(rifty).toEqual(git);
  });
  it('a pre-push hook that guards main by its symbolic-ref', async () => {
    const guard =
      'b=$(git symbolic-ref --short HEAD)\nif [ "$b" = main ]; then echo "no push from main" >&2; exit 1; fi';
    const { git, rifty } = await both(
      (r) => pre(r, guard),
      [p('origin', 'main'), ['checkout', '-b', 'side'], p('origin', 'side')],
    );
    expect(git.said.map((said) => (said as { code: number }).code)).toEqual([1, 0, 0]);
    expect(rifty).toEqual(git);
  });

  it('what git has and rifty lacks is refused by name before anything is sent', async () => {
    const options = [
      '--follow-tags',
      '--all',
      '--mirror',
      '--force-with-lease',
      '--atomic',
      '--prune',
    ];
    const { rifty } = await both(
      (r) => r,
      [
        ...options.map((option) => p('origin', option)),
        p('origin', 'refs/heads/*'),
        p('origin', ':'),
      ],
    );
    expect(rifty.there).toBe('');
    expect(rifty.said).toMatchObject(
      [...options.map((option) => option.slice(2)), 'wildcard-refspec', 'refspec'].map((what) => ({
        code: 128,
        err: expect.stringContaining(`git.push.${what}`),
      })),
    );
  });

  it('in a page without a proxy goes to the remote itself, but not to an address typed', async () => {
    vi.stubGlobal('location', { origin: 'https://page.test' });
    try {
      const { git, rifty } = await both((r) => r, [p('origin', 'main'), p('UP', 'main:x')]);
      expect(rifty.said[0]).toEqual(git.said[0]);
      expect(rifty.said[1]).toMatchObject({ code: 128, err: expect.stringContaining('git.cors') });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
