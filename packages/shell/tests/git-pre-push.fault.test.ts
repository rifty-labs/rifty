import { join } from 'node:path';
import { type VfsMutationGuard, syncMirror } from '@riftydev/vfs';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Shell } from '../src/index.ts';
import { repositoryTurn } from '../src/repository-lock.ts';
import { gitHttpBackend, gitHttpBackendAvailable, startGitServer } from './_git-http-server.ts';
import { ENV, Repo, load, native, root } from './_host-git.ts';

let serial = 0;
const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(close.splice(0).map((stop) => stop()));
});
const queue = (): VfsMutationGuard => {
  let last: Promise<unknown> = Promise.resolve();
  return (_, apply) => {
    const turn = last.then(() => apply());
    last = turn.catch(() => {});
    return turn;
  };
};
async function setup(body?: string, guard?: VfsMutationGuard, login = false) {
  const dir = join(root, String(++serial));
  const host = new Repo(join(dir, 'host')).mkdir('.').git('init', '-q', '-b', 'main');
  const up = new Repo(join(dir, 'up.git'))
    .mkdir('.')
    .git('init', '-q', '--bare', '-b', 'main')
    .git('config', 'http.receivepack', 'true');
  const requests: string[] = [];
  const during: { request?: () => void } = {};
  const { server, port } = await startGitServer(
    dir,
    (env) => {
      requests.push(env.REQUEST_METHOD!);
      during.request?.();
      // The same HTTP server can stand behind a CORS proxy.
      return gitHttpBackend({ ...env, PATH_INFO: env.PATH_INFO!.replace(/^\/proxy\/[^/]+/, '') });
    },
    login ? [] : undefined,
  );
  close.push(() => new Promise((resolve) => server.close(() => resolve())));
  const url = `http://localhost:${port}/up.git`;
  const oid = (r: Repo, ref = 'main') => native(r.dir, ['rev-parse', ref]).out.trim();
  host
    .git('remote', 'add', 'origin', url)
    .git('commit', '--allow-empty', '-qm', 'base')
    .git('push', '-q', up.dir, 'main');
  const a = oid(host);
  host.git('commit', '--allow-empty', '-qm', 'next');
  const b = oid(host);
  host
    .git('commit', '--allow-empty', '-qm', 'third')
    .git('branch', 'third')
    .git('reset', '--soft', b);
  const c = oid(host, 'third');
  const unrelated = native(host.dir, ['commit-tree', '-m', 'other', 'main^{tree}']).out.trim();
  host.git('branch', 'other', unrelated);
  if (body)
    host.write('.git/hooks/pre-push', `#!/bin/sh\n${body}\n`).chmod('.git/hooks/pre-push', 0o755);
  host.mkdir('sub');
  installMemoryFs();
  load(host.dir, '/r');
  const shell = new Shell({ cwd: '/r/sub', env: ENV, mutationGuard: guard });
  return {
    shell,
    a,
    b,
    c,
    unrelated,
    url,
    requests,
    during,
    remote: (ref?: string) => oid(up, ref),
    move: () => {
      host.git('push', '-q', '--no-verify', up.dir, 'third:main');
    },
  };
}
describe.skipIf(!gitHttpBackendAvailable())('pre-push over HTTP', () => {
  // Git 2.53 and git http-backend: it checks the local name again but reports the first oid.
  it.each([
    ['main', 'third', 'c', 0],
    ['HEAD:main', 'third', 'c', 0],
    ['main', 'main~1', 'a', 0],
    ['main', 'other', 'a', 1],
    ['--force origin main', 'other', 'unrelated', 0],
  ] as const)(
    'push %s after the hook moves the branch to %s [fault: torn-state]',
    async (spec, target, tip, code) => {
      const r = await setup(`echo "$GIT_PREFIX"; cat; git reset --soft ${target}`);
      const result = await r.shell.run(
        `git push ${spec.startsWith('--') ? spec : `origin ${spec}`}`,
      );
      expect(result.exitCode, result.stderr).toBe(code);
      expect(result.stdout).toBe(
        `sub/\n${spec.startsWith('HEAD') ? 'HEAD' : 'refs/heads/main'} ${r.b} refs/heads/main ${r.a}\n`,
      );
      expect(r.remote()).toBe(r[tip]);
      if (tip === 'a') expect(r.requests).toEqual(['GET']);
      if (code === 0)
        expect((await r.shell.run('git rev-parse origin/main')).stdout).toBe(`${r.b}\n`);
      else expect(result.stderr).toContain('non-fast-forward');
    },
  );
  it('a hook racing a force push cannot overwrite the new remote tip [fault: concurrent-same-key]', async () => {
    const r = await setup('another-push');
    r.shell.registerCommand('another-push', async () => {
      r.move();
      return 0;
    });
    const result = await r.shell.run('git push --force origin main');
    expect(result.exitCode, result.stderr).toBe(1);
    expect(r.remote()).toBe(r.c);
    expect(r.requests).not.toContain('POST');
  });
  it('a hook may run a nested writer, a later refusal stops the send [fault: torn-state]', async () => {
    let held = false;
    let stop = false;
    const r = await setup('git config test.hook yes && done-hook', async (_, write) => {
      if (held) throw new Error('recursive entry');
      if (stop) throw new Error('writes stopped');
      held = true;
      try {
        return await write();
      } finally {
        held = false;
      }
    });
    r.shell.registerCommand('done-hook', async () => {
      stop = true;
      return 0;
    });
    const sent = await r.shell.run('git push -u origin main');
    expect(sent.stderr).toContain('writes stopped');
    expect(r.remote()).toBe(r.a);
    expect(r.requests).toEqual(['GET']);
    expect((await r.shell.run('git config test.hook')).stdout).toBe('yes\n');
  });
  it('cancellation inside a hook sends nothing and frees the queue [fault: torn-state]', async () => {
    const r = await setup('echo holding; sleep 30', (_, apply) => apply());
    const abort = new AbortController();
    const result = await r.shell.run('git push origin main', {
      signal: abort.signal,
      awaitAbortSettlement: true,
      onChunk(s) {
        if (s.includes('holding')) abort.abort();
      },
    });
    expect(result.exitCode).toBe(130);
    expect(result.stderr).not.toContain('failed to push');
    expect(r.requests).toEqual(['GET']);
    expect(r.remote()).toBe(r.a);
    expect((await r.shell.run('git push --no-verify -u origin main')).exitCode).toBe(0);
    expect(r.remote()).toBe(r.b);
  });
  it('an unauthenticated handshake fails before pre-push', async () => {
    const r = await setup('echo ran; exit 3', undefined, true);
    const sent = await r.shell.run('git push origin main');
    expect(sent.exitCode, sent.stderr).toBe(128);
    expect(sent.stdout).toBe('');
    expect(r.remote()).toBe(r.a);
  });
  it('a push without hooks needs only one admission and no extra requests', async () => {
    let turns = 0;
    const r = await setup(undefined, (_, apply) => {
      turns++;
      return apply();
    });
    expect((await r.shell.run('git push origin main')).exitCode).toBe(0);
    expect(r.requests).toEqual(['GET', 'GET', 'POST']);
    expect(turns).toBe(1);
  });
  it('push -u waits for another git outside the owner queue [fault: lock-order]', async () => {
    const guard = queue();
    const r = await setup(undefined, guard);
    let sent: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
      sent = resolve;
    });
    r.during.request = () => r.requests.at(-1) === 'POST' && sent();
    // A child's git holds the repository, and its write goes through the same queue.
    const child = repositoryTurn({ fileSystem: syncMirror(), root: '/r' }, async () => {
      await arrived;
      await guard([{ kind: 'write', path: '/r/.git' }], async () => {});
    });
    const push = await r.shell.run('git push -u origin main');
    await child;
    expect(push.exitCode, push.stderr).toBe(0);
    expect((await r.shell.run('git config branch.main.remote')).stdout).toBe('origin\n');
  });
  it('a hook another terminal writes during discovery lands after the push [fault: concurrent-same-key]', async () => {
    const guard = queue();
    const r = await setup(undefined, guard);
    const hook = '/r/.git/hooks/pre-push';
    const other = new Shell({ cwd: '/r', env: ENV, mutationGuard: guard });
    const seen: boolean[] = [];
    let written: Promise<unknown> | undefined;
    r.during.request = () => {
      written ??= other.run(`echo 'exit 3' > ${hook}`);
      seen.push(syncMirror().existsSync(hook));
    };
    const sent = await r.shell.run('git push origin main');
    expect(sent.exitCode, sent.stderr).toBe(0);
    await written;
    expect([r.requests, seen]).toEqual([
      ['GET', 'GET', 'POST'],
      [false, false, false],
    ]);
    expect(syncMirror().existsSync(hook)).toBe(true);
  });
  // git too names what arrived before it reports a local write that failed.
  it.each([
    ['without a hook', undefined, 1],
    ['with a hook', 'exit 0', 2],
  ])(
    'the owner fails once the push is out, %s: what arrived is said first [fault: lossy-aggregate]',
    async (_, body, fails) => {
      let turns = 0;
      const r = await setup(body, async (_intents, apply) => {
        const value = await apply();
        if (++turns === fails) throw new Error('publication failed');
        return value;
      });
      const sent = await r.shell.run('git push -u origin main');
      expect(sent.exitCode).toBe(1);
      expect(sent.stderr).toBe(
        `To ${r.url}\n   ${r.a.slice(0, 7)}..${r.b.slice(0, 7)}  main -> main\ngit: publication failed\n`,
      );
      expect(r.remote()).toBe(r.b);
      expect((await r.shell.run('git config branch.main.remote')).stdout).toBe('origin\n');
    },
  );
  it('a moved tag is resolved again but an explicit object name stays fixed [fault: torn-state]', async () => {
    const r = await setup('git tag -f v1 third && git reset --soft third');
    expect((await r.shell.run('git tag v1')).exitCode).toBe(0);
    const sent = await r.shell.run(`git push origin v1 ${r.b}:refs/heads/pin`);
    expect(sent.exitCode, sent.stderr).toBe(0);
    expect(r.remote('refs/tags/v1')).toBe(r.c);
    expect(r.remote('refs/heads/pin')).toBe(r.b);
  });
  it('a pushurl reaches the hook as configured, while diagnostics hide its login', async () => {
    const r = await setup(
      'test "$1" = origin && test "$2" = "$(git config remote.origin.pushurl)" && echo matched; exit 3',
    );
    const configured = r.url.replace('://', '://example:dummy@');
    expect((await r.shell.run(`git config remote.origin.pushurl '${configured}'`)).exitCode).toBe(
      0,
    );
    const sent = await r.shell.run('git push -v origin main');
    expect([sent.exitCode, sent.stdout, sent.stderr]).toEqual([
      1,
      'matched\n',
      `Pushing to ${r.url}\nerror: failed to push some refs to '${r.url}'\n`,
    ]);
    expect(r.requests).toEqual(['GET']);
  });
  it('a pre-push hook gets the configured destination through a CORS proxy', async () => {
    const r = await setup('echo "$1 $2"; exit 3');
    const remote = 'https://git.example.invalid/up.git';
    vi.stubGlobal('__RIFTY_GIT_CORS_PROXY__', `${new URL(r.url).origin}/proxy`);
    try {
      expect((await r.shell.run(`git config remote.origin.pushurl ${remote}`)).exitCode).toBe(0);
      const result = await r.shell.run('git push origin main');
      expect(result.stdout, result.stderr).toBe(`origin ${remote}\n`);
      expect(result.exitCode).toBe(1);
      expect(r.requests).toEqual(['GET']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('a new repository at the caller stops publication [fault: concurrent-same-key]', async () => {
    const r = await setup('git init -q sub', (_, apply) => apply());
    const sent = await r.shell.run('git push origin main');
    expect(sent.exitCode, sent.stderr).toBe(128);
    expect(sent.stderr).toContain('repository root changed');
    expect(r.requests).toEqual(['GET']);
    expect(r.remote()).toBe(r.a);
  });
});
