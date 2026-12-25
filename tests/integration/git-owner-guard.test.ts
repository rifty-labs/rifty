/**
 * git in a terminal of the Workbench writes files through the owner of the project, which lets a
 * command write nothing but what it named before the names of the new files are judged.
 */
import { join } from 'node:path';
import { RegistryClient } from '@riftydev/npm-client';
import { Shell } from '@riftydev/shell';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  gitHttpBackendAvailable,
  startGitServer,
} from '../../packages/shell/tests/_git-http-server.ts';
import {
  ENV,
  Repo,
  load,
  native,
  root,
  save,
  state,
} from '../../packages/shell/tests/_host-git.ts';
import { SyncMirrorVfs } from '../../packages/workbench/src/glue/sync-mirror-vfs.ts';
import { createOwnerPackageState } from '../../packages/workbench/src/workers/owner-package-state.ts';
import { createOwnerVfsAuthorityComposition } from '../../packages/workbench/src/workers/owner-vfs-authority.ts';

const ROOT = '/.rifty/workbench/v2/projects/project-a/tree';

/** A terminal at the root of a project whose files are those of the host directory `from`. */
function terminal(from: string) {
  const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(new MemoryFsSync(), {
    ownerEpoch: 'git-owner-guard',
    initialRoots: ['/'],
  });
  setSyncMirror(authority, { async: new SyncMirrorVfs() });
  load(from, ROOT);
  const { mutations } = createOwnerPackageState({
    initial: {
      cfg: {
        runtime: 'node-cli',
        root: ROOT,
        entryPath: `${ROOT}/a`,
        packageName: 'x',
        packageVersion: '1.0.0',
        installDeps: {},
        packageJson: '{}',
        seedFiles: {},
      },
      templateId: 'x',
      slug: 'project-a',
      fromScratch: true,
    },
    vfs: new SyncMirrorVfs(),
    fsSync: authority,
    installStampClaims,
    flush: () => authority.flush(),
    nodeWorkerRuntimeEnv: {},
    log: () => {},
    registry: new RegistryClient({
      baseUrl: 'https://example.test/registry',
      fetch: async () => new Response('', { status: 599 }),
    }),
    resolverUrl: () => undefined,
    resolverBundleBaseUrl: () => undefined,
    resolverPin: () => undefined,
  });
  return new Shell({
    cwd: ROOT,
    env: ENV,
    mutationGuard: mutations.guardedMutation,
    assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
  });
}

let serial = 0;
/** The same lines on one repository: the host's git beside rifty in the project. */
async function both(setup: (r: Repo) => unknown, lines: string[]) {
  const [host, back] = [join(root, `g${serial}`), join(root, `g${serial++}-back`)];
  native(root, ['clone', '-q', join(root, 'up.git'), host]);
  setup(new Repo(host));
  const shell = terminal(host);
  for (const line of lines) {
    const { exitCode, stderr } = await shell.run(`git ${line}`);
    expect(exitCode, `${line}: ${stderr}`).toBe(0);
  }
  save(ROOT, back);
  return { host, back };
}

beforeAll(() => {
  const r = new Repo(join(root, 'src')).mkdir('.').git('init', '-q', '-b', 'main');
  r.write('a', '1\n').write('d/b', '1\n').git('add', '.').git('commit', '-qm', 'one');
  r.git('branch', 'gone').git('checkout', '-qb', 'feature').write('f', '1\n').git('add', '.');
  r.git('commit', '-qm', 'feature').git('checkout', '-q', 'main');
  r.git('checkout', '-qb', 'other').write('o', '1\n').git('add', '.').git('commit', '-qm', 'other');
  r.git('checkout', '-q', 'main');
  r.git('commit', '-q', '--allow-empty', '-m', 'two');
  r.git('clone', '-q', '--bare', '.', join(root, 'up.git'));
});

it.each<[string, string[]]>([
  [
    'merge, fast-forward and not',
    ['merge origin/feature', 'reset --hard HEAD~1', 'merge origin/other'],
  ],
  ['cherry-pick, revert', ['commit -am mine', 'cherry-pick origin/other', 'revert HEAD']],
  ['stash', ['stash', 'stash pop', 'stash', 'stash apply', 'stash drop']],
  ['restore', ['restore .', 'checkout -- a', 'checkout origin/other -- .']],
  [
    'move, remove, commit',
    ['mv d/b d/c', 'rm -f a', 'commit -am x', 'commit --amend -m y', 'tag v'],
  ],
  ['switch', ['checkout -f feature', 'switch main', 'switch -c n origin/other', 'branch -D main']],
  ['init again', ['init']],
])('%s', async (_, lines) => {
  const { host, back } = await both((r) => r.write('a', 'mine\n'), lines);
  for (const line of lines) {
    const run = native(host, line.split(' '));
    expect(run, line).toMatchObject({ code: 0 });
  }
  const { files, index } = state(back);
  expect({ files, index }).toEqual({ files: state(host).files, index: state(host).index });
});

describe.runIf(gitHttpBackendAvailable())('git pull in a project', () => {
  let http: Awaited<ReturnType<typeof startGitServer>>;
  beforeAll(async () => {
    http = await startGitServer(root);
  });
  afterAll(() => http.server.close());

  const FORMS: Record<string, [setup: (r: Repo) => unknown, line: string]> = {
    'pull origin main': [() => {}, 'pull origin main'],
    'the branch followed': [() => {}, 'pull'],
    'an address': [() => {}, 'pull URL main'],
    '--prune, the refs packed': [
      (r) => {
        r.git('pack-refs', '--all');
        native(join(root, 'up.git'), ['branch', '-D', 'gone']);
      },
      'pull --prune',
    ],
    'refs kept beside refs/remotes': [
      (r) => r.git('config', 'remote.origin.fetch', '+refs/heads/*:refs/up/*'),
      'pull origin main',
    ],
    'branches kept as branches': [
      (r) => r.git('config', '--add', 'remote.origin.fetch', '+refs/heads/new:refs/heads/theirs'),
      'pull',
    ],
    'a shallow clone': [
      (r) => {
        const oid = native(r.dir, ['rev-parse', 'HEAD']).out;
        r.write('.git/shallow', oid);
      },
      'pull',
    ],
  };
  it.each(Object.entries(FORMS))('%s', async (_, [setup, line]) => {
    const url = `http://localhost:${http.port}/up.git`;
    const [src, up] = [new Repo(join(root, 'src')), join(root, 'up.git')];
    const { host, back } = await both(
      (r) => {
        setup(r);
        // What there is to fetch: a commit, a tag, a branch.
        const n = String(serial);
        src.write('a', `${n}\n`).write(`new${n}`, '').git('add', '.').git('commit', '-qm', n);
        src.git('tag', '-m', n, `v${n}`).git('branch', '-f', 'new');
        src.git('push', '-q', '-f', up, 'main', 'new', `v${n}`);
      },
      [`config remote.origin.url ${url}`, line.replace('URL', url)],
    );
    expect(native(host, line.replace('URL', up).split(' '))).toMatchObject({ code: 0 });
    const seen = (dir: string) => {
      const { files, index, refs, status } = state(dir);
      // TODO(backlog: shell/git-fetch-tags): git brings the tags of what it fetched.
      return { files, index, status, refs: refs.replace(/^refs\/tags\/.*\n/gm, '') };
    };
    expect(seen(back)).toEqual(seen(host));
    expect(native(back, ['fsck', '--no-dangling']).code).toBe(0);
  });
});
