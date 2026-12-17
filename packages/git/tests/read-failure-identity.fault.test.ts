/**
 * Faults: storage read failures under every Git operation (quota-perm-fail /
 * provenance-lie at the VFS→isomorphic-git boundary). isomorphic-git's
 * `FileSystem.read`/`readdir` collapse ANY rejection into absence (`null`/`[]`);
 * the facade must surface the exact `VfsError` instead — absence stays proven
 * (ENOENT/ENOTDIR/EISDIR probes), never inferred from a swallowed failure.
 * ADR-0357.
 */
import { type MemoryVfs, VfsError } from '@riftydev/vfs';
import { afterEach, expect, it, vi } from 'vitest';
import { commitRefusal } from '../src/commit-refusal.ts';
import { carryExactReadFailures } from '../src/exact-read-failures.ts';
import type { GitFs } from '../src/fs-adapter.ts';
import { makeGit } from '../src/git.ts';
import { gitFsOf, memoryVfs, syncOf } from './memory-fs.ts';

const ID = { name: 'T', email: 't@e.com', timestamp: 1_600_000_000, timezoneOffset: 0 };

function looseObjectPath(root: string, oid: string): string {
  return `${root}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`;
}

async function seededRepo(root = '/r'): Promise<{
  vfs: MemoryVfs;
  g: ReturnType<typeof makeGit>;
  head: string;
  fs: GitFs;
}> {
  const vfs = memoryVfs();
  await vfs.mkdir(`${root}/src`, { recursive: true });
  const fs = gitFsOf(vfs);
  const g = makeGit({ fs, dir: root });
  await g.init();
  await vfs.writeFile(`${root}/src/main.js`, 'console.log("one");\n');
  await g.add('src/main.js');
  const head = await g.commit({ message: 'one', author: ID, committer: ID });
  return { vfs, g, head, fs };
}

/** Faults enter at the adapter's promise verbs (the iso-git boundary); the adapter runs as shipped. */
function failReadsOf(fs: GitFs, failure: VfsError): void {
  const readFile = fs.promises.readFile.bind(fs.promises);
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === failure.path) throw failure;
    return await readFile(path, opts);
  });
}

async function rejectedValue(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => undefined,
    (error: unknown) => error,
  );
}

/** Distinguishes a resolve from a rejection whose VALUE is undefined/null. */
async function settlement(run: Promise<unknown>): Promise<{ rejected: boolean; value: unknown }> {
  return run.then(
    (value) => ({ rejected: false, value }),
    (value: unknown) => ({ rejected: true, value }),
  );
}

/** Byte-exact recursive snapshot incl. DIRECTORY topology; never throws — a
 *  missing/unreadable root records as a divergent entry instead of escaping. */
async function snapshotTree(vfs: MemoryVfs, root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    let entries: Awaited<ReturnType<MemoryVfs['readdir']>>;
    try {
      entries = await vfs.readdir(dir);
    } catch (error) {
      out[`${dir}/`] = `UNREADABLE:${String(error)}`;
      return;
    }
    out[`${dir}/`] = entries
      .map((entry) => entry.name)
      .sort()
      .join('|');
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory) await walk(path);
      else out[path] = Array.from(await vfs.readFile(path)).join(',');
    }
  };
  await walk(root);
  return out;
}

/** Boundary decorator: scripted reads, recorded writes, unused stat verbs. */
function stubGitFs(
  read: () => Promise<Uint8Array | string>,
  onWrite: (p: string) => void,
  readdir: () => Promise<string[]> = async () => [],
): GitFs {
  const unused = async (): Promise<never> => {
    throw new Error('unused verb');
  };
  return {
    promises: {
      readFile: read,
      writeFile: async (p) => onWrite(p),
      unlink: async (p) => onWrite(p),
      readdir,
      mkdir: async (p) => onWrite(p),
      rmdir: async (p) => onWrite(p),
      stat: unused,
      lstat: unused,
      readlink: unused,
      symlink: async (_target, p) => onWrite(p),
      chmod: async () => undefined,
    },
  };
}

/** Every verb on the PROTOTYPE with receiver-bound private state — a valid
 *  structural GitFs the carrier must not break (no own-property assumptions). */
class PrototypeGitFsPromises {
  readonly #inner: GitFs['promises'];
  constructor(inner: GitFs['promises']) {
    this.#inner = inner;
  }
  readFile(p: string, opts?: { encoding?: 'utf8' } | 'utf8'): Promise<Uint8Array | string> {
    return this.#inner.readFile(p, opts);
  }
  writeFile(p: string, data: Uint8Array | string, opts?: unknown): Promise<void> {
    return this.#inner.writeFile(p, data, opts);
  }
  unlink(p: string): Promise<void> {
    return this.#inner.unlink(p);
  }
  readdir(p: string): Promise<string[]> {
    return this.#inner.readdir(p);
  }
  mkdir(p: string): Promise<void> {
    return this.#inner.mkdir(p);
  }
  rmdir(p: string): Promise<void> {
    return this.#inner.rmdir(p);
  }
  stat(p: string): ReturnType<GitFs['promises']['stat']> {
    return this.#inner.stat(p);
  }
  lstat(p: string): ReturnType<GitFs['promises']['lstat']> {
    return this.#inner.lstat(p);
  }
  readlink(p: string): Promise<string> {
    return this.#inner.readlink(p);
  }
  symlink(target: string, p: string): Promise<void> {
    return this.#inner.symlink(target, p);
  }
  chmod(p: string, mode: number): Promise<void> {
    return this.#inner.chmod(p, mode);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

it('[fault: quota-perm-fail][fault: provenance-lie] resolveRef surfaces the exact ref read failure, never absence', async () => {
  const { vfs, g, fs } = await seededRepo();
  const failure = new VfsError('EIO', '/r/.git/refs/heads/main', 'injected ref read failure');
  failReadsOf(fs, failure);

  expect(await rejectedValue(g.resolveRef('HEAD'))).toBe(failure);
});

it('[fault: quota-perm-fail][fault: provenance-lie] log surfaces the exact commit object read failure', async () => {
  const { vfs, g, head, fs } = await seededRepo();
  const failure = new VfsError(
    'EACCES',
    looseObjectPath('/r', head),
    'injected commit object read failure',
  );
  failReadsOf(fs, failure);

  expect(await rejectedValue(g.log())).toBe(failure);
});

it('[fault: quota-perm-fail][fault: provenance-lie] show surfaces the exact tree object read failure', async () => {
  const { vfs, g, fs } = await seededRepo();
  const tree = (await g.log())[0]?.tree;
  if (tree === undefined) throw new Error('expected a head commit tree');
  const failure = new VfsError('EIO', looseObjectPath('/r', tree), 'injected tree read failure');
  failReadsOf(fs, failure);

  expect(await rejectedValue(g.show(tree))).toBe(failure);
});

it('[fault: provenance-lie] a pointer read for excludes preserves a frozen storage failure', async () => {
  const { vfs, fs, g } = await seededRepo();
  syncOf(vfs).renameSync('/r/.git', '/metadata');
  await vfs.writeFile('/r/.git', 'gitdir: ../metadata\n');
  await vfs.writeFile('/r/other', 'x');
  const failure = Object.freeze(new VfsError('EIO', '/r/.git', 'unreadable pointer'));
  const read = fs.promises.readFile.bind(fs.promises);
  let reads = 0;
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === failure.path && ++reads === 2) throw failure;
    return read(path, opts);
  });
  await expect(g.status()).rejects.toBe(failure);
});

it('[fault: quota-perm-fail] status preserves a read error in a separate Git directory', async () => {
  const { vfs, fs, g } = await seededRepo();
  syncOf(vfs).renameSync('/r/.git', '/metadata');
  await vfs.writeFile('/r/.git', 'gitdir: ../metadata\n');
  await vfs.mkdir('/metadata/info', { recursive: true });
  await vfs.writeFile('/metadata/info/exclude', 'hidden\n');
  await vfs.writeFile('/r/hidden', 'x');
  const failure = new VfsError('EIO', '/metadata/info/exclude', 'unreadable excludes');
  failReadsOf(fs, failure);
  await expect(g.status()).rejects.toBe(failure);
});

it('[fault: quota-perm-fail][fault: provenance-lie] status surfaces a workdir readdir failure instead of reporting the subtree deleted', async () => {
  const { g, fs } = await seededRepo();
  const failure = new VfsError('EIO', '/r/src', 'injected workdir readdir failure');
  const readdir = fs.promises.readdir.bind(fs.promises);
  vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
    if (path === failure.path) throw failure;
    return await readdir(path);
  });

  expect(await rejectedValue(g.status())).toBe(failure);
});

it('[fault: quota-perm-fail][fault: provenance-lie] commit never orphans history when the parent ref read fails', async () => {
  const { vfs, g, head, fs } = await seededRepo();
  await vfs.writeFile('/r/src/main.js', 'console.log("two");\n');
  await g.add('src/main.js');
  const failure = new VfsError(
    'EIO',
    '/r/.git/refs/heads/main',
    'injected parent ref read failure',
  );
  failReadsOf(fs, failure);

  const rejected = await rejectedValue(g.commit({ message: 'two', author: ID, committer: ID }));
  vi.restoreAllMocks();

  // Without the carrier, isomorphic-git treats the unreadable ref as "no
  // parent" and commits a PARENTLESS root, silently orphaning history.
  expect.soft(rejected).toBe(failure);
  const log = await g.log();
  expect(log.map(({ oid }) => oid)).toEqual([head]);
});

it('[fault: quota-perm-fail] concurrent operations on one instance each surface the exact failure', async () => {
  const { vfs, g, fs } = await seededRepo();
  const failure = new VfsError('EIO', '/r/.git/HEAD', 'injected HEAD read failure');
  failReadsOf(fs, failure);

  const [status, log] = await Promise.all([rejectedValue(g.status()), rejectedValue(g.log())]);
  expect.soft(status).toBe(failure);
  expect(log).toBe(failure);
});

it('[fault: quota-perm-fail][fault: torn-state] reset --hard never mutates the worktree over a swallowed index read', async () => {
  const { vfs, g, head, fs } = await seededRepo();
  await vfs.writeFile('/r/src/main.js', 'console.log("two");\n');
  await g.add('src/main.js');
  const second = await g.commit({ message: 'two', author: ID, committer: ID });
  const failure = new VfsError('EIO', '/r/.git/index', 'injected index read failure');
  failReadsOf(fs, failure);

  // isomorphic-git swallows the index read into an EMPTY index; without the
  // write gate the workdir is rewritten to the target before the loud reject.
  const rejected = await rejectedValue(g.reset({ target: head, mode: 'hard' }));
  vi.restoreAllMocks();

  expect.soft(rejected).toBe(failure);
  expect.soft(await vfs.readFileText('/r/src/main.js')).toBe('console.log("two");\n');
  expect(await g.resolveRef('HEAD')).toBe(second);
});

it('[fault: quota-perm-fail][fault: provenance-lie] commitRefusal surfaces a transient HEAD ref failure instead of claiming an unborn repo', async () => {
  const { g, fs } = await seededRepo();
  const failure = new VfsError('EIO', '/r/.git/refs/heads/main', 'injected refusal ref failure');
  const readFile = fs.promises.readFile.bind(fs.promises);
  let matchingReads = 0;
  // First read (status' TREE walk) succeeds; the unborn probe's read fails.
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === failure.path && ++matchingReads >= 2) throw failure;
    return await readFile(path, opts);
  });

  expect(await rejectedValue(commitRefusal(g))).toBe(failure);
});

it('[fault: quota-perm-fail][fault: provenance-lie] clone-failure cleanup never deletes a pre-existing .git over a transient gitdir probe failure', async () => {
  const { vfs, head } = await seededRepo();
  // assertPortablePaths arms the clone-failure cleanup path (removeTree .git).
  const fs = gitFsOf(vfs);
  const g = makeGit({ fs, dir: '/r', assertPortablePaths: () => undefined });
  // Byte-exact .git snapshot: partial deletion (objects, index, config, refs)
  // must be as loud as losing HEAD.
  const gitBefore = await snapshotTree(vfs, '/r/.git');
  const failure = new VfsError('EIO', '/r/.git', 'injected gitdir probe failure');
  let injected = false;
  for (const verb of ['stat', 'lstat'] as const) {
    const call = fs.promises[verb].bind(fs.promises);
    vi.spyOn(fs.promises, verb).mockImplementation(async (path) => {
      if (!injected && path === failure.path) {
        injected = true;
        throw failure;
      }
      return await call(path);
    });
  }

  // Without the absence guard the probe collapses EIO into "no gitdir": the
  // clone then fails at the network and its cleanup removeTree's the REAL repo.
  const rejected = await rejectedValue(g.clone({ url: 'http://127.0.0.1:1/x.git' }));
  vi.restoreAllMocks();

  // Settlements captured FIRST so every assertion executes on the defect too.
  const headAfter = await settlement(g.resolveRef('HEAD'));
  const gitAfter = await snapshotTree(vfs, '/r/.git');
  expect.soft(rejected).toBe(failure);
  expect.soft(headAfter).toEqual({ rejected: false, value: head });
  expect(gitAfter).toEqual(gitBefore);
});

it('[fault: observable-order][fault: provenance-lie] a failure belongs only to its own operation, never to a concurrent one', async () => {
  const { g, head, fs } = await seededRepo();
  const failure = new VfsError(
    'EIO',
    looseObjectPath('/r', head),
    'injected commit object read failure',
  );
  // Gate getConfig's read so it is provably in flight while log fails; only
  // log touches the failed path, so only log may reject.
  let releaseConfig = (): void => undefined;
  const configGate = new Promise<void>((resolve) => {
    releaseConfig = resolve;
  });
  const readFile = fs.promises.readFile.bind(fs.promises);
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === failure.path) throw failure;
    if (path === '/r/.git/config') await configGate;
    return await readFile(path, opts);
  });

  const logRejection = rejectedValue(g.log());
  const config = g.getConfig('user.name');
  expect.soft(await logRejection).toBe(failure);
  releaseConfig();
  await expect(config).resolves.toBeUndefined();
});

it('[fault: provenance-lie] latch keeps the identity of an undefined rejection and still fail-stops writes', async () => {
  const writes: string[] = [];
  const carrier = carryExactReadFailures(
    stubGitFs(
      () => Promise.reject(undefined),
      (p) => writes.push(p),
    ),
  );

  const settled = await settlement(
    carrier.guard(async () => {
      // isomorphic-git style: swallow the read, then write over the swallow.
      await carrier.fs.promises.readFile('/latched').catch(() => undefined);
      await carrier.fs.promises.writeFile('/w', 'data');
      return 'ok';
    }),
  );

  expect.soft(settled).toEqual({ rejected: true, value: undefined });
  expect(writes).toEqual([]);
});

it('[fault: provenance-lie] the FIRST rejection wins for an undefined latch too: a later failure never replaces it', async () => {
  const writes: string[] = [];
  let reads = 0;
  const carrier = carryExactReadFailures(
    stubGitFs(
      () =>
        Promise.reject(
          reads++ === 0 ? undefined : new VfsError('EIO', '/second', 'second failure'),
        ),
      (p) => writes.push(p),
    ),
  );

  const settled = await settlement(
    carrier.guard(async () => {
      await carrier.fs.promises.readFile('/first').catch(() => undefined);
      await carrier.fs.promises.readFile('/second').catch(() => undefined);
      await carrier.fs.promises.writeFile('/w', 'data');
      return 'ok';
    }),
  );

  expect.soft(settled.rejected).toBe(true);
  expect.soft(settled.value).toBeUndefined();
  expect(writes).toEqual([]);
});

it('[fault: provenance-lie] a readdir undefined rejection latches with exact identity and fail-stops writes', async () => {
  const writes: string[] = [];
  const carrier = carryExactReadFailures(
    stubGitFs(
      async () => new Uint8Array(),
      (p) => writes.push(p),
      () => Promise.reject(undefined),
    ),
  );

  const settled = await settlement(
    carrier.guard(async () => {
      await carrier.fs.promises.readdir('/latched-dir').catch(() => undefined);
      await carrier.fs.promises.writeFile('/w', 'data');
      return 'ok';
    }),
  );

  expect.soft(settled.rejected).toBe(true);
  expect.soft(settled.value).toBeUndefined();
  expect(writes).toEqual([]);
});

it('[fault: provenance-lie] a readdir null rejection wins first; a later distinct failure never replaces it', async () => {
  const writes: string[] = [];
  const carrier = carryExactReadFailures(
    stubGitFs(
      () => Promise.reject(new VfsError('EIO', '/second', 'second failure')),
      (p) => writes.push(p),
      () => Promise.reject(null),
    ),
  );

  const settled = await settlement(
    carrier.guard(async () => {
      await carrier.fs.promises.readdir('/latched-dir').catch(() => undefined);
      await carrier.fs.promises.readFile('/second').catch(() => undefined);
      await carrier.fs.promises.writeFile('/w', 'data');
      return 'ok';
    }),
  );

  expect.soft(settled.rejected).toBe(true);
  expect.soft(settled.value).toBeNull();
  expect(writes).toEqual([]);
});

it('[fault: provenance-lie] the FIRST non-absence rejection wins; a later failure never replaces a null latch', async () => {
  const writes: string[] = [];
  let reads = 0;
  const carrier = carryExactReadFailures(
    stubGitFs(
      () => Promise.reject(reads++ === 0 ? null : new VfsError('EIO', '/second', 'second failure')),
      (p) => writes.push(p),
    ),
  );

  const settled = await settlement(
    carrier.guard(async () => {
      await carrier.fs.promises.readFile('/first').catch(() => undefined);
      await carrier.fs.promises.readFile('/second').catch(() => undefined);
      await carrier.fs.promises.writeFile('/w', 'data');
      return 'ok';
    }),
  );

  expect.soft(settled).toEqual({ rejected: true, value: null });
  expect(writes).toEqual([]);
});

it('[fault: sibling-drift] a prototype-backed GitFs drives the facade end-to-end with exact failure identity', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/p/src', { recursive: true });
  const inner = gitFsOf(vfs);
  const proto: GitFs = { promises: new PrototypeGitFsPromises(inner.promises) };
  const g = makeGit({ fs: proto, dir: '/p' });
  await g.init();
  await vfs.writeFile('/p/src/a.js', 'x\n');
  await g.add('src/a.js');
  const oid = await g.commit({ message: 'm', author: ID, committer: ID });
  expect.soft(await g.resolveRef('HEAD')).toBe(oid);

  const failure = new VfsError('EIO', '/p/.git/refs/heads/main', 'injected proto ref failure');
  failReadsOf(inner, failure);
  expect(await rejectedValue(g.resolveRef('HEAD'))).toBe(failure);
});

/** Label every adapter verb of each `fs` into `activity` (full-verb no-progress). */
function instrumentAllVerbs(
  fss: readonly GitFs[],
  activity: string[],
  readFileHook?: (path: string) => Promise<void> | void,
): void {
  for (const fs of fss) {
    const promises = fs.promises;
    const readFile = promises.readFile.bind(promises);
    vi.spyOn(promises, 'readFile').mockImplementation(async (path, opts) => {
      activity.push(`read:${path}`);
      if (readFileHook) await readFileHook(path);
      return await readFile(path, opts);
    });
    for (const verb of [
      'readdir',
      'stat',
      'lstat',
      'readlink',
      'unlink',
      'mkdir',
      'rmdir',
    ] as const) {
      const call = promises[verb].bind(promises) as (path: string) => Promise<unknown>;
      vi.spyOn(promises, verb).mockImplementation((async (path: string) => {
        activity.push(`${verb}:${path}`);
        return await call(path);
      }) as never);
    }
    const writeFile = promises.writeFile.bind(promises);
    vi.spyOn(promises, 'writeFile').mockImplementation(async (path, data, opts) => {
      activity.push(`write:${path}`);
      return await writeFile(path, data, opts);
    });
    const symlink = promises.symlink.bind(promises);
    vi.spyOn(promises, 'symlink').mockImplementation(async (target, path) => {
      activity.push(`symlink:${path}`);
      return await symlink(target, path);
    });
    const chmod = promises.chmod.bind(promises);
    vi.spyOn(promises, 'chmod').mockImplementation(async (path, mode) => {
      activity.push(`chmod:${path}`);
      return await chmod(path, mode);
    });
  }
}

/** Drain until PROVEN quiescent: no new fs activity across a full macrotask
 *  turn — stronger than any fixed sleep, nothing in flight can still progress. */
async function drainUntilQuiet(activity: string[]): Promise<void> {
  let last = -1;
  while (activity.length !== last) {
    last = activity.length;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

it('[fault: observable-order][fault: poisoned-cache] one instance serializes in FIFO order; the queue key is the instance, not the fs or dir; the queue survives a rejection', async () => {
  const { vfs, g, head, fs: repoFs } = await seededRepo();
  // Facade over the EXACT same GitFs OBJECT and same dir: an fs- or dir-keyed
  // queue would wrongly couple it to `g`.
  const gSameDir = makeGit({ fs: repoFs, dir: '/r' });
  // Facade over the same MemoryVfs, different dir, resolving the SAME ref NAME
  // (`refs/heads/main`) — per-instance key + same-refname-lock probe.
  await vfs.mkdir('/r2/src', { recursive: true });
  const g2Fs = gitFsOf(vfs);
  const g2 = makeGit({ fs: g2Fs, dir: '/r2' });
  await g2.init();
  await vfs.writeFile('/r2/src/other.js', 'x\n');
  await g2.add('src/other.js');
  await g2.commit({ message: 'other', author: ID, committer: ID });

  const activity: string[] = [];
  let releaseHold = (): void => undefined;
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  let signalHeadEntered = (): void => undefined;
  const headEntered = new Promise<void>((resolve) => {
    signalHeadEntered = resolve;
  });
  // ONE-SHOT hold of a loose OBJECT read: object reads take no isomorphic-git
  // GLOBAL per-refname lock, so only the holder's own instance may stall; the
  // same path read by other instances passes through.
  const failure = new VfsError('EIO', looseObjectPath('/r', head), 'injected held-op failure');
  let holdTaken = false;
  instrumentAllVerbs([repoFs, g2Fs], activity, async (path) => {
    if (path === failure.path && !holdTaken) {
      holdTaken = true;
      signalHeadEntered();
      await hold;
      throw failure;
    }
  });

  const held = rejectedValue(g.log());
  // Explicit ENTRY barrier: the head op is provably inside its stall.
  await headEntered;
  await expect(gSameDir.log()).resolves.toHaveLength(1);
  await expect(g2.log()).resolves.toHaveLength(1);
  await drainUntilQuiet(activity);
  const preFollower = activity.length;
  const follower1 = g.getConfig('user.name').then((value) => {
    activity.push('settle:config');
    return value;
  });
  const follower2 = g.listBranches().then((value) => {
    activity.push('settle:branches');
    return value;
  });
  const follower3 = g.add('src/main.js').then(() => {
    activity.push('settle:add');
  });
  await drainUntilQuiet(activity);
  // TOTAL zero-activity: after the quiescent baseline only followers could
  // act (head stalled, probes settled) — no verb, no path projections.
  expect.soft(activity.length).toBe(preFollower);
  releaseHold();
  expect.soft(await held).toBe(failure);
  // The queue recovers after the rejection and preserves FIFO order across
  // read-only AND mutating followers.
  expect.soft(await follower1).toBeUndefined();
  expect.soft(await follower2).toEqual(['main']);
  expect.soft(await settlement(follower3)).toEqual({ rejected: false, value: undefined });
  const settleOrder = activity.filter((a) => a.startsWith('settle:'));
  expect(settleOrder).toEqual(['settle:config', 'settle:branches', 'settle:add']);
}, 10_000);

it('[fault: unbounded-read][fault: observable-order] a stalled network head holds only its own instance queue; a fresh instance proceeds; settlement releases the queue', async () => {
  const { vfs } = await seededRepo();
  const other = await seededRepo('/q');
  let releaseNet = (): void => undefined;
  const netGate = new Promise<void>((resolve) => {
    releaseNet = resolve;
  });
  let signalNetEntered = (): void => undefined;
  const netEntered = new Promise<void>((resolve) => {
    signalNetEntered = resolve;
  });
  const activity: string[] = [];
  const netFs = gitFsOf(vfs);
  instrumentAllVerbs([netFs], activity);
  const gNet = makeGit({
    fs: netFs,
    dir: '/r',
    http: {
      async request() {
        signalNetEntered();
        await netGate;
        throw new Error('injected network stall settled');
      },
    },
  });

  // fetch here; clone/pull/push ride the SAME transport + queue (sweep: one
  // lifecycle pin, ADR-0357 names the sibling heads).
  const netHead = rejectedValue(gNet.fetch({ url: 'http://127.0.0.1:9/x.git' }));
  // Explicit ENTRY barrier: the network head is provably inside its stall.
  await netEntered;
  await expect(other.g.log()).resolves.toHaveLength(1);
  await drainUntilQuiet(activity);
  const preStatus = activity.length;
  const queuedStatus = gNet.status();
  await drainUntilQuiet(activity);
  // TOTAL zero-activity: only the queued status could act after the baseline
  // — same-process semantics for ONE instance; other instances proceed.
  expect.soft(activity.length).toBe(preStatus);
  releaseNet();
  expect.soft(await netHead).toBeInstanceOf(Error);
  const entries = await settlement(queuedStatus);
  expect.soft(entries.rejected).toBe(false);
  expect((entries.value as { kind: string }[]).every((entry) => entry.kind === 'supported')).toBe(
    true,
  );
}, 10_000);

// Fail-stop matrix: 4 mutating verbs × 3 latch identities, one INDEPENDENT case
// each — a red cell never hides the cells after it.
const FAILSTOP_LATCHES = [
  ['a VfsError', (): unknown => new VfsError('EIO', '/latched', 'latched read failure')],
  ['an undefined', (): unknown => undefined],
  ['a null', (): unknown => null],
] as const;
const FAILSTOP_VERBS = ['writeFile', 'unlink', 'mkdir', 'rmdir'] as const;
for (const [latchName, makeLatch] of FAILSTOP_LATCHES) {
  for (const verb of FAILSTOP_VERBS) {
    it(`[fault: torn-state][fault: sibling-drift] ${verb} fail-stops with ${latchName} latch — exact rejection, zero delegate effects`, async () => {
      const latch = makeLatch();
      const effects: string[] = [];
      const carrier = carryExactReadFailures(
        stubGitFs(
          () => Promise.reject(latch),
          (p) => effects.push(p),
        ),
      );

      let verbOutcome: unknown = 'NOT-RUN';
      const settled = await settlement(
        carrier.guard(async () => {
          await carrier.fs.promises.readFile('/latched').catch(() => undefined);
          const run =
            verb === 'writeFile'
              ? carrier.fs.promises.writeFile('/w', 'data')
              : verb === 'unlink'
                ? carrier.fs.promises.unlink('/u')
                : verb === 'mkdir'
                  ? carrier.fs.promises.mkdir('/m')
                  : carrier.fs.promises.rmdir('/d');
          verbOutcome = await run.then(
            () => 'RESOLVED',
            (error: unknown) => error,
          );
          return 'completed';
        }),
      );

      expect.soft(verbOutcome).toBe(latch);
      expect.soft(settled.rejected).toBe(true);
      expect.soft(settled.value).toBe(latch);
      expect(effects).toEqual([]);
    });
  }
}

it.each(['unstaged', 'head-workdir'] as const)(
  '[fault: provenance-lie] %s diff admits only tracked subtrees',
  async (kind) => {
    const { fs, g, vfs } = await seededRepo();
    await vfs.writeFile('/r/.gitignore', 'src\n');
    await vfs.writeFile('/r/src/main.js', 'edited');
    await vfs.mkdir('/r/src/tmp', {});
    const failure = new VfsError('EIO', '/r/src/tmp', 'unreadable sibling');
    const { readdir } = fs.promises;
    const reads = vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
      if (path === failure.path) throw failure;
      return readdir(path);
    });
    expect(await g.diff({ kind })).toMatchObject([{ filepath: 'src/main.js', change: 'modify' }]);
    expect(reads).not.toHaveBeenCalledWith(failure.path);
    await vfs.writeFile('/r/src/tmp/tracked', 'tracked');
    await g.add('src/tmp/tracked', { force: true });
    await expect(g.diff({ kind })).rejects.toBe(failure);
  },
);

it('[fault: provenance-lie] recursive add skips unreadable excluded directories', async () => {
  const { fs, g, vfs } = await seededRepo();
  await vfs.writeFile('/r/.gitignore', 'build/\n');
  await vfs.mkdir('/r/build', {});
  const failure = new VfsError('EIO', '/r/build', 'unreadable build directory');
  const { readdir } = fs.promises;
  const reads = vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
    if (path === failure.path) throw failure;
    return readdir(path);
  });
  await g.add('.');
  expect(reads).not.toHaveBeenCalledWith(failure.path);
  await expect(g.add('.', { force: true })).rejects.toBe(failure);
});

it('[fault: provenance-lie] update never probes untracked siblings', async () => {
  const { fs, g, vfs } = await seededRepo();
  await vfs.writeFile('/r/src/main.js', 'edited');
  await vfs.writeFile('/r/src/untracked', 'private');
  const failure = new VfsError('EIO', '/r/src/untracked', 'untracked sibling');
  const { lstat } = fs.promises;
  vi.spyOn(fs.promises, 'lstat').mockImplementation(async (path) => {
    if (path === failure.path) throw failure;
    return lstat(path);
  });
  await g.add('.', { update: true });
  expect(await g.diff({ kind: 'staged' })).toMatchObject([
    { filepath: 'src/main.js', change: 'modify' },
  ]);
  await expect(g.add('.')).rejects.toBe(failure);
});

it('[fault: provenance-lie] a ref-only deletion needs no listing of its untracked replacement', async () => {
  const { fs, g } = await seededRepo();
  await g.remove('src/main.js');
  const failure = new VfsError('EIO', '/r/src', 'untracked replacement');
  const { readdir } = fs.promises;
  vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
    if (path === failure.path) throw failure;
    return readdir(path);
  });
  expect(await g.diff({ kind: 'head-workdir' })).toMatchObject([
    { filepath: 'src/main.js', change: 'delete' },
  ]);
});

it('[fault: provenance-lie] scoped add reads only its subtree and preserves listing failures', async () => {
  const { fs, g, vfs } = await seededRepo();
  await vfs.mkdir('/r/other', {});
  const failure = new VfsError('EIO', '/r/other', 'unreadable directory');
  const { readdir } = fs.promises;
  vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
    if (path === failure.path) throw failure;
    return readdir(path);
  });
  await vfs.writeFile('/r/src/main.js', 'changed');
  await g.add('src');
  await expect(g.add('.')).rejects.toBe(failure);
  expect(await g.currentBranch()).toBe('main');
});

it('[fault: provenance-lie] add consults rules only for untracked entries', async () => {
  const { fs, g, vfs } = await seededRepo();
  await vfs.writeFile('/r/.gitignore', 'src\n');
  const failure = new VfsError('EIO', '/r/.gitignore', 'unreadable rules');
  failReadsOf(fs, failure);
  await g.add('src/main.js');
  await g.add('src');
  await vfs.writeFile('/r/src/new', 'other');
  await expect(g.add('src')).rejects.toBe(failure);
  expect(await g.listFiles()).toEqual(['src/main.js']);
});

it('[fault: provenance-lie] add stops before probing later siblings on failure', async () => {
  const { fs, vfs, g } = await seededRepo();
  await vfs.writeFile('/r/bad', 'bad');
  const first = new VfsError('EIO', '/r/bad', 'failed sibling');
  const { lstat, readdir } = fs.promises;
  vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => (await readdir(path)).sort());
  const probes = vi.spyOn(fs.promises, 'lstat').mockImplementation(async (path) => {
    if (path === first.path) throw first;
    return lstat(path);
  });
  await expect(g.add('.')).rejects.toBe(first);
  await expect(g.currentBranch()).resolves.toBe('main');
  expect(probes).not.toHaveBeenCalledWith('/r/src');
});

it.each(['unstaged', 'head-workdir'] as const)(
  '[fault: provenance-lie] %s diff never lists a directory replacing an indexed file',
  async (kind) => {
    const { fs, g, vfs } = await seededRepo();
    await vfs.writeFile('/r/src/a', 'tracked');
    await g.add('src/a');
    await g.commit({ message: 'two', author: ID });
    await vfs.writeFile('/r/.gitignore', 'src/\n');
    await vfs.writeFile('/r/src/main.js', 'changed');
    await fs.promises.unlink('/r/src/a');
    await vfs.mkdir('/r/src/a', {});
    const failure = new VfsError('EACCES', '/r/src/a', 'unreadable replacement');
    const { readdir } = fs.promises;
    const reads = vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
      if (path === failure.path) throw failure;
      return readdir(path);
    });
    expect(await g.diff({ kind })).toMatchObject([
      { filepath: 'src/a', change: 'delete' },
      { filepath: 'src/main.js', change: 'modify' },
    ]);
    expect(reads).not.toHaveBeenCalledWith(failure.path);
  },
);

it('[fault: provenance-lie] abandoned commit preflight cannot poison the next operation', async () => {
  const { fs, g, vfs } = await seededRepo();
  await vfs.mkdir('/r/b/deep', { recursive: true });
  await vfs.writeFile('/r/b/deep/y', 'nested');
  await g.add('b');
  await g.commit({ message: 'nested', author: ID });
  const child = async (oid: string, name: string) => {
    const tree = await g.show(oid);
    const entry = tree.type === 'tree' && tree.entries.find((e) => e.path === name);
    if (!entry) throw new Error(`expected tree child ${name}`);
    return entry.oid;
  };
  const root = (await g.log())[0]?.tree;
  if (!root) throw new Error('expected head tree');
  const first = new VfsError('EIO', looseObjectPath('/r', await child(root, 'src')), 'failed tree');
  const b = await child(root, 'b');
  const late = new VfsError('EIO', looseObjectPath('/r', await child(b, 'deep')), 'late tree');
  const { readFile } = fs.promises;
  let resume!: () => void;
  let resumed!: () => void;
  const hold = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const issued = new Promise<void>((resolve) => {
    resumed = resolve;
  });
  let next = false;
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === first.path) throw first;
    if (path === looseObjectPath('/r', b)) await hold;
    if (path === late.path) {
      resumed();
      throw late;
    }
    if (next && path === '/r/.git/HEAD') {
      resume();
      await issued;
    }
    return readFile(path, opts);
  });
  await expect(g.hasStagedChanges()).rejects.toBe(first);
  next = true;
  await expect(g.currentBranch()).resolves.toBe('main');
});

it('[fault: provenance-lie] restore preserves a parent creation failure', async () => {
  const { vfs, g, fs } = await seededRepo();
  syncOf(vfs).renameSync('/r/src', '/r/old');
  const failure = new VfsError('EIO', '/r/src', 'cannot create parent');
  const { mkdir } = fs.promises;
  vi.spyOn(fs.promises, 'mkdir').mockImplementation(async (path) => {
    if (path === failure.path) throw failure;
    return mkdir(path);
  });
  await expect(
    g.checkout({ op: 'restore', source: 'HEAD', pathspecs: ['src/main.js'] }),
  ).rejects.toBe(failure);
});

it('[fault: provenance-lie] restore reads the selected blob before removing an obstructing link', async () => {
  const { vfs, g, fs } = await seededRepo();
  const disk = syncOf(vfs);
  disk.renameSync('/r/src', '/r/target');
  disk.symlinkSync('target', '/r/src');
  const oid = await g.hashBlob('console.log("one");\n');
  const failure = new VfsError('EIO', looseObjectPath('/r', oid), 'unreadable restore blob');
  failReadsOf(fs, failure);
  await expect(
    g.checkout({ op: 'restore', source: 'HEAD', pathspecs: ['src/main.js'] }),
  ).rejects.toBe(failure);
  expect(await fs.promises.readlink('/r/src')).toBe('target');
});

it.each(['file', 'directory'] as const)(
  '[fault: torn-state] add never publishes conflicting paths when replacing a tracked %s',
  async (shape) => {
    const { fs, g, vfs } = await seededRepo();
    const disk = syncOf(vfs);
    await vfs.writeFile('/r/.gitignore', 'src/\n');
    const leaf = 'src/main.js';
    const child = `${leaf}/child`;
    disk.rmSync(`/r/${leaf}`, {});
    disk.mkdirSync(`/r/${leaf}`, {});
    await vfs.writeFile(`/r/${child}`, 'nested');
    if (shape === 'directory') {
      await g.remove(leaf);
      await g.add(child, { force: true });
      await g.commit({ message: 'directory', author: ID });
      disk.renameSync(`/r/${leaf}`, '/r/old');
      await vfs.writeFile(`/r/${leaf}`, 'flat');
    }
    const failure = new VfsError('EACCES', '/r/.git/index', 'after index write');
    const { lstat, writeFile } = fs.promises;
    let written = false;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, data, opts) => {
      await writeFile(path, data, opts);
      if (path === failure.path) written = true;
    });
    vi.spyOn(fs.promises, 'lstat').mockImplementation(async (path) => {
      if (path === failure.path && written) {
        written = false;
        throw failure;
      }
      return lstat(path);
    });
    await expect(g.add(leaf, { force: true })).rejects.toBe(failure);
    vi.restoreAllMocks();
    const index = await g.listFiles();
    expect(index).toEqual([shape === 'file' ? child : leaf]);
    expect((await g.diff({ kind: 'staged' })).map((entry) => entry.filepath)).toContain(
      shape === 'file' ? leaf : child,
    );
  },
);

it.each(['success', 'read', 'write'] as const)(
  '[fault: torn-state] add publishes a file-to-directory replacement once (%s)',
  async (fault) => {
    const { fs, g, vfs } = await seededRepo();
    const disk = syncOf(vfs);
    await vfs.writeFile('/r/.gitignore', 'src/\n');
    await vfs.writeFile('/r/src/main.js', 'staged only');
    await g.add('src/main.js');
    const index = '/r/.git/index';
    const before = await fs.promises.readFile(index);
    disk.rmSync('/r/src/main.js', {});
    disk.mkdirSync('/r/src/main.js', {});
    const child = '/r/src/main.js/child';
    await vfs.writeFile(child, 'child');
    const failure = new VfsError('EACCES', fault === 'read' ? child : index, 'one-shot refusal');
    if (fault === 'read') failReadsOf(fs, failure);
    const { writeFile } = fs.promises;
    let attempts = 0;
    let published = 0;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (path, data, opts) => {
      if (path === index && ++attempts === 1 && fault === 'write') throw failure;
      await writeFile(path, data, opts);
      if (path === index) published++;
    });
    const result = await settlement(g.add('src/main.js', { force: true }));
    vi.restoreAllMocks();
    if (fault === 'success') {
      expect(result.rejected).toBe(false);
      expect(await g.listFiles()).toEqual(['src/main.js/child']);
      expect(published).toBe(1);
    } else {
      expect.soft(result.rejected).toBe(true);
      expect.soft(result.value).toBe(failure);
      expect.soft(published).toBe(0);
      expect(await fs.promises.readFile(index)).toEqual(before);
    }
    expect(attempts).toBe(fault === 'read' ? 0 : 1);
  },
);

it('[fault: provenance-lie] an abandoned diff subtree cannot poison the next operation', async () => {
  const { fs, vfs, g } = await seededRepo();
  await vfs.writeFile('/r/.gitignore', 'src\n');
  await vfs.writeFile('/r/src/main.js', 'changed');
  await vfs.writeFile('/r/bad', 'bad');
  await g.add('bad');
  const first = new VfsError('EIO', '/r/bad', 'failed sibling');
  const late = new VfsError('EIO', '/r/src/main.js', 'abandoned blob');
  const { lstat, readdir, readFile } = fs.promises;
  let resume!: () => void;
  const hold = new Promise<void>((resolve) => {
    resume = resolve;
  });
  vi.spyOn(fs.promises, 'readdir').mockImplementation(async (path) => {
    if (path === '/r/src') await hold;
    return readdir(path);
  });
  vi.spyOn(fs.promises, 'lstat').mockImplementation(async (path) => {
    if (path === first.path) throw first;
    return lstat(path);
  });
  await expect(g.diff()).rejects.toBe(first);
  let resumed = false;
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === '/r/.git/HEAD') {
      resume();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (path === late.path) {
      resumed = true;
      throw late;
    }
    return readFile(path, opts);
  });
  await expect(g.currentBranch()).resolves.toBe('main');
  expect(resumed).toBe(true);
});

it('[fault: observable-order][fault: provenance-lie] an abandoned parallel read never poisons the NEXT operation window', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r/src', { recursive: true });
  const fs = gitFsOf(vfs);
  const g = makeGit({ fs, dir: '/r' });
  await g.init();
  await vfs.writeFile('/r/src/a.js', 'a1\n');
  await vfs.writeFile('/r/src/b.js', 'b1\n');
  await g.add('src/a.js');
  await g.add('src/b.js');
  const c1 = await g.commit({ message: 'one', author: ID, committer: ID });
  await vfs.writeFile('/r/src/a.js', 'a2\n');
  await vfs.writeFile('/r/src/b.js', 'b2\n');
  await g.add('src/a.js');
  await g.add('src/b.js');
  const c2 = await g.commit({ message: 'two', author: ID, committer: ID });

  // diff reads a file's OLD and NEW blobs in one Promise.all: the OLD read
  // fails immediately and the pending NEW read is ABANDONED — its late
  // rejection must latch into the window that ISSUED it, never into the next
  // operation's window.
  const failureA = new VfsError(
    'EIO',
    looseObjectPath('/r', await g.hashBlob('a1\n')),
    'injected blob A failure',
  );
  const failureB = new VfsError(
    'EIO',
    looseObjectPath('/r', await g.hashBlob('a2\n')),
    'injected blob B failure',
  );
  let releaseSibling = (): void => undefined;
  const siblingGate = new Promise<void>((resolve) => {
    releaseSibling = resolve;
  });
  let inStatus = false;
  const readFile = fs.promises.readFile.bind(fs.promises);
  vi.spyOn(fs.promises, 'readFile').mockImplementation(async (path, opts) => {
    if (path === failureA.path) throw failureA;
    if (path === failureB.path) {
      // Deliver the sibling rejection INSIDE the next operation's window.
      await siblingGate;
      throw failureB;
    }
    if (inStatus) releaseSibling();
    return await readFile(path, opts);
  });

  const diffRejection = await rejectedValue(g.diff({ kind: 'refs', oldRef: c1, newRef: c2 }));
  // B is gated until status runs, so the diff's window holds A alone.
  expect.soft(diffRejection).toBe(failureA);
  inStatus = true;
  const statusAfter = await settlement(g.status());
  expect(statusAfter.rejected).toBe(false);
});

it('absence stays trustworthy: an unborn HEAD still reports git absence, not a storage failure', async () => {
  const vfs = memoryVfs();
  await vfs.mkdir('/r', { recursive: true });
  const g = makeGit({ fs: gitFsOf(vfs), dir: '/r' });
  await g.init();

  const rejected = await rejectedValue(g.resolveRef('HEAD'));
  expect((rejected as { code?: unknown } | undefined)?.code).toBe('NotFoundError');
});

it('absence stays trustworthy: EISDIR ref-directory probes stay semantic absence, not failures', async () => {
  const { vfs, g, head } = await seededRepo();
  // `refs/heads/feat` is a DIRECTORY (branch feat/x): resolving `feat` probes
  // it with readFile → EISDIR, which real git treats as "candidate absent".
  await vfs.mkdir('/r/.git/refs/heads/feat', { recursive: true });
  await vfs.writeFile('/r/.git/refs/heads/feat/x', `${head}\n`);

  expect(await g.resolveRef('feat/x')).toBe(head);
  const rejected = await rejectedValue(g.resolveRef('feat'));
  expect((rejected as { code?: unknown } | undefined)?.code).toBe('NotFoundError');
});
