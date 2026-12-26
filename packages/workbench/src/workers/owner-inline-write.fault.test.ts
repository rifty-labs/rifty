import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/internal';
import { Shell } from '@riftydev/shell';
import { type VfsMutationIntent, guardVfsMutations } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { installArtifactIdentity } from '../glue/install-artifact-identity.ts';
import { createInstallStampAuthority } from '../glue/install-stamp-authority.ts';
import { createPackageMutationExecutor } from '../glue/package-mutation-executor.ts';
import { SyncMirrorVfs } from '../glue/sync-mirror-vfs.ts';
import { definePlaygroundProject } from '../workbench/internal/playground-project-definition.ts';
import type { OwnerProjectVfsFrame } from '../workbench/project-vfs-protocol.ts';
import { createOwnerVfsAuthorityComposition } from './owner-vfs-authority.ts';
import {
  type PackageAcquisitionAdapter,
  type PackageAcquisitionProject,
  type PackageInstallExecution,
  createPackageAcquisitionAuthority,
} from './package-acquisition-authority.ts';
import { createPlaygroundProjectAuthority } from './playground-project-authority.ts';
import { createWorkbenchOwnerChildVfsMutationGuard } from './workbench-owner-child-vfs.ts';
import { type WorkbenchProjectVfs, createWorkbenchProjectVfs } from './workbench-project-vfs.ts';

/** ADR-0667: a child write whose every stage answers synchronously is applied and answered in the
 * turn it arrived; any stage with something ahead keeps the queued path and its order. */

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const OTHER_ROOT = '/projects/other';
const OTHER: PackageAcquisitionProject = {
  projectId: 'other',
  root: OTHER_ROOT,
  slug: 'other',
  identity: installArtifactIdentity,
};
const PACKAGE_JSON = '{"name":"other","version":"1.0.0"}\n';
const PLAN = Object.freeze({
  kind: 'vite',
  id: 'scratch',
  starterId: 'starter-a',
  templateId: 'vite-template-v1',
  files: {
    '/index.html': '<main>inline write</main>\n',
    '/package.json': '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"8.0.0"}}\n',
    '/src/main.ts': 'export {};\n',
  },
  devDependencies: { vite: '8.0.0' },
  port: 5173,
  firstMaterialization: { kind: 'install' },
} as const);

interface Gate {
  /** Settles when the held operation reached its hold. */
  readonly entered: Promise<void>;
  hold(): Promise<void>;
  open(): void;
}

function gate(): Gate {
  let enter!: () => void;
  let open!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    entered,
    hold: () => {
      enter();
      return opened;
    },
    open: () => open(),
  };
}

/** Microtask turns until `value` settles; 0 = answered in the call's turn. */
async function turns(value: unknown): Promise<number> {
  if (!(value instanceof Promise)) return 0;
  let done = false;
  value.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  let count = 0;
  while (!done) {
    await Promise.resolve();
    count += 1;
  }
  return count;
}

/** Storage durability: when a flush answers is the storage's moment; a row may hold it. */
class HeldFlushFs extends MemoryFsSync {
  held: Gate | null = null;
  async flush(): Promise<{ readonly failures: readonly never[]; readonly total: 0 }> {
    await this.held?.hold();
    return { failures: [], total: 0 };
  }
}

const NO_SHADOWS = planShadowSubstitutionsFromLockfile({ lockfileVersion: 3, packages: {} });

/** A guest RPC arrives as its own task (sync-RPC wakes are tasks). */
const nextTask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function stack(options: { readonly warm?: false } = {}) {
  const storage = new HeldFlushFs();
  const composition = createOwnerVfsAuthorityComposition(storage, {
    ownerEpoch: 'owner-inline-write-fault',
    initialRoots: ['/', '/.rifty'],
  });
  const { authority, appliedMutations, installStampClaims } = composition;
  authority.mkdirSync(OTHER_ROOT, { recursive: true });
  authority.writeFileSync(`${OTHER_ROOT}/package.json`, encoder.encode(PACKAGE_JSON));
  const stamps = createInstallStampAuthority({
    vfs: new SyncMirrorVfs(),
    fsSync: authority,
    claimIo: installStampClaims,
  });
  /** What the operations queued ahead do; each row sets the one it holds. */
  const ahead: {
    install: PackageAcquisitionAdapter['install'];
    reset: () => Promise<void>;
    switchProject: () => Promise<void>;
  } = {
    install: async () => {
      throw new Error('no install in this row');
    },
    reset: async () => {},
    switchProject: async () => {},
  };
  const packages = createPackageAcquisitionAuthority({
    stamps,
    stampTransition: { flush: () => authority.flush() },
    adapter: {
      readPackageLock: async () => ({ lockfileVersion: 3, packages: {} }),
      planSnapshotRestore: async () => ({ status: 'rejected', reason: 'not offered' }),
      install: (command, execution) => ahead.install(command, execution),
      reset: () => ahead.reset(),
      switchProject: () => ahead.switchProject(),
    },
  });
  let stage = 0;
  const playground = await createPlaygroundProjectAuthority({
    ...composition,
    persistence: 'required',
    now: () => '2026-12-25T00:00:00.000Z',
    createStageId: () => `inline-stage-${String(++stage)}`,
    acquisition: Object.freeze({
      ensure: async () => Object.freeze({ kind: 'install' as const, snapshotFailures: [] }),
    }),
    projectSave: packages,
  });
  const definition = definePlaygroundProject(PLAN, {
    apiBaseUrl: 'https://playground.invalid/app/',
    clientUrl: 'https://playground.invalid/app/index.html',
  });
  await playground.createScratch({ definition });
  const opened = await playground.openProject(definition);
  const root = opened.projectRoot;
  const project: PackageAcquisitionProject = {
    projectId: 'scratch',
    root,
    slug: 'scratch',
    identity: installArtifactIdentity,
  };
  const mutations = createPackageMutationExecutor({
    packages,
    fs: authority,
    assertPortablePaths: (paths) => authority.assertPortablePaths(paths),
    activeProject: () => project,
  });
  const fatal: Error[] = [];
  const frames: OwnerProjectVfsFrame[] = [];
  const vfs = createWorkbenchProjectVfs({
    projectRoot: root,
    publicRoot: '/home/project',
    authority,
    appliedMutations,
    packageMutations: mutations,
    durability: 'ephemeral',
    emit: (frame) => void frames.push(frame),
    recordMutationNow: (kind, treeRevision, intents) =>
      playground.recordMutationNow({
        kind,
        project: opened,
        treeRevision,
        ...(intents === undefined ? {} : { intents }),
      }),
    fatal: (error) => {
      fatal.push(error);
    },
  });
  vfs.publishSnapshot();
  let active: { readonly root: string; readonly vfs: WorkbenchProjectVfs } | null = { root, vfs };
  const guard = createWorkbenchOwnerChildVfsMutationGuard({ activeProject: () => active });
  const order: string[] = [];
  /** One guest file write, through the child guard as the sync-RPC handler calls it. */
  const write = (name: string, during?: () => void) => {
    const path = `${root}/src/${name}`;
    const intents: readonly VfsMutationIntent[] = [{ kind: 'write', path }];
    return guardVfsMutations(guard, intents, () => {
      during?.();
      authority.writeFileSync(path, encoder.encode(name));
      order.push(`${name} applied`);
      return null;
    });
  };
  const read = (name: string): string | null => {
    const path = `${root}/src/${name}`;
    return authority.existsSync(path) ? decoder.decode(authority.readFileBytesSync(path)) : null;
  };
  if (options.warm !== false) {
    // The first guest edit marks Scratch dirty: a catalog write, today's path. Settle it.
    await write('warm.txt');
    await nextTask();
  }
  return {
    storage,
    authority,
    packages,
    playground,
    opened,
    mutations,
    vfs,
    root,
    fatal,
    frames,
    ahead,
    order,
    write,
    read,
    switchActive(next: typeof active) {
      active = next;
    },
  };
}

type Stack = Awaited<ReturnType<typeof stack>>;

/** Behind something queued: a Promise, not applied while it holds, applied in order after it. */
async function expectQueuedBehind(
  h: Stack,
  name: string,
  held: Gate,
  release: () => Promise<unknown> = async () => {},
): Promise<void> {
  await held.entered;
  const reply = h.write(name);
  expect(reply).toBeInstanceOf(Promise);
  await nextTask();
  expect(h.read(name)).toBeNull();
  held.open();
  await release();
  await expect(reply).resolves.toBeNull();
  expect(h.read(name)).toBe(name);
  // Nothing ahead any more: the next write is back in its turn.
  await nextTask();
  expect(await turns(h.write(`${name}.after`))).toBe(0);
  expect(h.fatal).toEqual([]);
}

describe('owner inline write (ADR-0667)', () => {
  it('answers an idle guest write in the turn it arrived: applied, published, recorded', async () => {
    const h = await stack();
    const revisions: number[] = [];
    h.vfs.subscribeRevisions((revision) => revisions.push(revision));
    const counts: number[] = [];
    for (let index = 0; index < 5; index += 1) {
      await nextTask();
      const before = h.authority.treeRevision;
      const reply = h.write(`f${String(index)}.txt`);
      counts.push(await turns(reply));
      expect(reply).toBeNull();
      expect(revisions.at(-1)).toBe(h.authority.treeRevision);
      expect(h.authority.treeRevision).toBeGreaterThan(before);
    }
    // main: 19 turns per idle write (measured on cc0835df95).
    expect(counts).toEqual([0, 0, 0, 0, 0]);
    expect(h.read('f4.txt')).toBe('f4.txt');
    expect(h.playground.catalogSnapshot().scratch).toMatchObject({ dirty: true });
    expect(h.fatal).toEqual([]);
  });

  describe('stays on the queued path behind one operation of each kind', () => {
    it('a terminal install in the package FIFO', async () => {
      const h = await stack();
      const held = gate();
      h.ahead.install = async () => {
        await held.hold();
        throw new Error('held install ends');
      };
      const install = h.packages
        .dispatch({ type: 'terminal-install', project: OTHER, argv: [] })
        .catch((error: unknown) => error);
      await expectQueuedBehind(h, 'behind-install.txt', held, () => install);
    });

    it('an ensure in the package FIFO', async () => {
      const h = await stack();
      const held = gate();
      h.ahead.install = async () => {
        await held.hold();
        throw new Error('held ensure ends');
      };
      const ensure = h.packages
        .dispatch({ type: 'ensure', project: OTHER, packageJsonText: PACKAGE_JSON })
        .catch((error: unknown) => error);
      await expectQueuedBehind(h, 'behind-ensure.txt', held, () => ensure);
    });

    it('a package reset in the package FIFO', async () => {
      const h = await stack();
      const held = gate();
      h.ahead.reset = () => held.hold();
      const reset = h.packages.dispatch({ type: 'reset', target: { root: OTHER_ROOT } });
      await expectQueuedBehind(h, 'behind-reset.txt', held, () => reset);
    });

    it('a project switch in the package FIFO', async () => {
      const h = await stack();
      const held = gate();
      h.ahead.switchProject = () => held.hold();
      const switched = h.packages.dispatch({ type: 'project-switch', from: null, to: OTHER });
      await expectQueuedBehind(h, 'behind-switch.txt', held, () => switched);
    });

    it('a package.json edit in the package FIFO', async () => {
      const h = await stack();
      const held = gate();
      const edit = h.packages.dispatch({
        type: 'package-json-edit',
        project: OTHER,
        mutate: () => held.hold(),
      });
      await expectQueuedBehind(h, 'behind-edit.txt', held, () => edit);
    });

    it('an owner guarded mutation still applying', async () => {
      const h = await stack();
      const held = gate();
      const owner = h.mutations.guardedMutation([{ kind: 'write', path: `${OTHER_ROOT}/x` }], () =>
        held.hold(),
      );
      await expectQueuedBehind(h, 'behind-mutation.txt', held, () => owner);
    });

    it('a child admission held across spawn', async () => {
      const h = await stack();
      const held = gate();
      const reservation = await h.packages.reserveChildAdmission(h.root);
      void held.hold();
      await expectQueuedBehind(h, 'behind-child.txt', held, async () => reservation.commit());
    });

    it('a project Save holding the FIFO', async () => {
      const h = await stack();
      const held = gate();
      const identity = { root: OTHER_ROOT, slug: 'other' };
      const save = h.packages
        .projectSave({ source: identity, target: identity }, async (rebind) => {
          await held.hold();
          return rebind();
        })
        .catch((error: unknown) => error);
      await expectQueuedBehind(h, 'behind-save.txt', held, () => save);
    });

    it('a catalog operation of the Playground project', async () => {
      const h = await stack({ warm: false });
      const held = gate();
      h.storage.held = held;
      // npm's observer records outside the FIFO: the catalog persists Scratch dirty, held.
      const recorded = h.playground.recordMutation({
        kind: 'package-manifest',
        project: h.opened,
        treeRevision: h.playground.treeRevision(),
      });
      await held.entered;
      h.storage.held = null;
      let answered = false;
      const reply = h.write('behind-catalog.txt');
      expect(reply).toBeInstanceOf(Promise);
      void Promise.resolve(reply).then(() => {
        answered = true;
      });
      await nextTask();
      expect(answered).toBe(false);
      held.open();
      await recorded;
      await expect(reply).resolves.toBeNull();
      expect(h.read('behind-catalog.txt')).toBe('behind-catalog.txt');
      await nextTask();
      expect(await turns(h.write('behind-catalog.after'))).toBe(0);
    });

    it('a publication barrier and a consistent read', async () => {
      const h = await stack();
      const held = gate();
      const consistent = h.vfs.readConsistent(() => held.hold());
      await expectQueuedBehind(h, 'behind-read.txt', held, () => consistent);
      const barrier = h.vfs.publicationBarrier();
      const reply = h.write('behind-barrier.txt');
      expect(reply).toBeInstanceOf(Promise);
      await barrier;
      await expect(reply).resolves.toBeNull();
    });
  });

  describe('the barrier gate releases its held writes in arrival order, in the turn it opens', () => {
    /** A consistent read that holds admission until `open`. */
    async function held(h: Stack) {
      const read = gate();
      const consistent = h.vfs.readConsistent(() => read.hold());
      await read.entered;
      return {
        open: async () => {
          read.open();
          await consistent;
        },
      };
    }

    it('a write held at a barrier is applied before one that arrives as the barrier opens', async () => {
      for (let offset = 0; offset <= 12; offset += 1) {
        const h = await stack();
        await nextTask();
        h.order.length = 0;
        const held = gate();
        const consistent = h.vfs.readConsistent(() => held.hold());
        await held.entered;
        const first = h.write('first.txt');
        expect(first).toBeInstanceOf(Promise);
        held.open();
        for (let turn = 0; turn < offset; turn += 1) await Promise.resolve();
        const second = h.write('second.txt');
        await Promise.all([consistent, first, second]);
        expect(h.order, `offset ${String(offset)}`).toEqual([
          'first.txt applied',
          'second.txt applied',
        ]);
        expect(h.fatal).toEqual([]);
      }
    });

    it('a write issued by a released write runs after the rest of the held ones', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      let nested: unknown = null;
      const unsubscribe = h.vfs.subscribeRevisions(() => {
        unsubscribe();
        nested = h.write('nested.txt');
      });
      const first = h.write('first.txt');
      const second = h.write('second.txt');
      await barrier.open();
      await Promise.all([first, second, nested]);
      expect(h.order).toEqual(['first.txt applied', 'second.txt applied', 'nested.txt applied']);
      expect(h.fatal).toEqual([]);
    });

    it('a project replacement held at a barrier enters the FIFO before a write held after it', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      const replaced = h.vfs.recoverableProjectReplace(
        () => {
          h.order.push('replace prepared');
        },
        () => {
          h.order.push('replace applied');
          return { status: 'committed', value: null };
        },
      );
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      const after = h.write('after.txt');
      await barrier.open();
      await Promise.all([replaced, after]);
      expect(h.order).toEqual(['replace prepared', 'replace applied', 'after.txt applied']);
      expect(h.fatal).toEqual([]);
    });

    it('a page commit held at a barrier enters the FIFO before a write held after it', async () => {
      const h = await stack();
      await nextTask();
      const path = `${h.root}/src/commit.txt`;
      h.authority.writeFileSync(path, encoder.encode('before'));
      await h.vfs.publicationBarrier();
      h.order.length = 0;
      const barrier = await held(h);
      const committed = h.vfs.handleFrame({
        type: 'rifty:owner-vfs-commit',
        request: {
          kind: 'write',
          operationId: 'held-commit',
          path,
          data: encoder.encode('page'),
          expectedVersion: h.authority.versionOf(path),
        },
      });
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      const after = h.write('commit.txt');
      await barrier.open();
      await Promise.all([committed, after]);
      const terminals = h.frames.filter((frame) => frame.type === 'rifty:owner-vfs-commit-ack');
      expect(terminals).toEqual([
        expect.objectContaining({ operationId: 'held-commit', ok: true }),
      ]);
      expect(h.read('commit.txt')).toBe('commit.txt');
      expect(h.fatal).toEqual([]);
    });

    it('a recoverable mutation held at a barrier enters the FIFO before a write held after it', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      const path = `${h.root}/src/recoverable.txt`;
      const recovered = h.vfs.recoverableMutation([{ kind: 'write', path }], () => {
        h.authority.writeFileSync(path, encoder.encode('recoverable'));
        h.order.push('recoverable applied');
        return { status: 'committed', value: null };
      });
      for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
      const after = h.write('recoverable.txt');
      await barrier.open();
      await Promise.all([recovered, after]);
      expect(h.order).toEqual(['recoverable applied', 'recoverable.txt applied']);
      expect(h.read('recoverable.txt')).toBe('recoverable.txt');
      expect(h.fatal).toEqual([]);
    });

    it('a write held at a barrier enters the FIFO before a replacement or recoverable mutation requested after it', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      const before = h.write('before-replace.txt');
      const replaced = h.vfs.recoverableProjectReplace(
        () => {
          h.order.push('replace prepared');
        },
        () => {
          h.order.push('replace applied');
          return { status: 'committed', value: null };
        },
      );
      const ahead = h.write('before-recoverable.txt');
      const recoverablePath = `${h.root}/src/recoverable.txt`;
      const recovered = h.vfs.recoverableMutation(
        [{ kind: 'write', path: recoverablePath }],
        () => {
          h.authority.writeFileSync(recoverablePath, encoder.encode('recoverable'));
          h.order.push('recoverable applied');
          return { status: 'committed', value: null };
        },
      );
      const after = h.write('after.txt');
      await barrier.open();
      await Promise.all([before, replaced, ahead, recovered, after]);
      expect(h.order).toEqual([
        'before-replace.txt applied',
        'replace prepared',
        'replace applied',
        'before-recoverable.txt applied',
        'recoverable applied',
        'after.txt applied',
      ]);
      expect(h.fatal).toEqual([]);
    });

    it('a consistent read requested while a write is held reads what was admitted, without it (as on main)', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      const write = h.write('held.txt');
      const seen = h.vfs.readConsistent(() => h.read('held.txt'));
      await barrier.open();
      await expect(seen).resolves.toBeNull();
      await write;
      expect(h.read('held.txt')).toBe('held.txt');
      expect(h.fatal).toEqual([]);
    });

    it('a held write that throws fails alone; the next held write still applies', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      const failure = new Error('held apply failed');
      const failing = Promise.resolve(
        h.write('fails.txt', () => {
          throw failure;
        }),
      );
      const next = h.write('next.txt');
      await barrier.open();
      await expect(failing).rejects.toBe(failure);
      await expect(next).resolves.toBeNull();
      expect(h.order).toEqual(['next.txt applied']);
      expect(await turns(h.write('after.txt'))).toBe(0);
      expect(h.fatal).toEqual([]);
    });

    it('a barrier requested by a released write holds the rest again, in order', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      let again: Promise<void> | null = null;
      let during: unknown = null;
      const unsubscribe = h.vfs.subscribeRevisions(() => {
        unsubscribe();
        h.order.push('barrier requested');
        again = h.vfs.publicationBarrier();
        // Arrives while the gate is held again: after the ones it still holds.
        during = h.write('during.txt');
      });
      const first = h.write('first.txt');
      const second = h.write('second.txt');
      const third = h.write('third.txt');
      await barrier.open();
      expect(again).not.toBeNull();
      expect(h.read('second.txt')).toBeNull();
      const later = h.write('later.txt');
      expect(later).toBeInstanceOf(Promise);
      await again;
      await Promise.all([first, second, third, during, later]);
      expect(h.order).toEqual([
        'first.txt applied',
        'barrier requested',
        'second.txt applied',
        'third.txt applied',
        'during.txt applied',
        'later.txt applied',
      ]);
      expect(h.fatal).toEqual([]);
    });

    it('close while writes are held refuses them as the gate opens and settles', async () => {
      const h = await stack();
      await nextTask();
      h.order.length = 0;
      const barrier = await held(h);
      const refused = Promise.resolve(h.write('refused.txt'));
      const closing = h.vfs.close();
      await barrier.open();
      await expect(refused).rejects.toThrow(/closed/i);
      // Close settles, with the refusal it waited for (as on main).
      await expect(closing).rejects.toThrow(/closed/i);
      expect(h.order).toEqual([]);
      expect(h.read('refused.txt')).toBeNull();
    });

    it('a stream of overlapping writes does not starve a barrier', async () => {
      const h = await stack();
      await nextTask();
      // Each write's apply spans two tasks and one arrives each task: the backlog grows, and
      // without the gate an admitted write would be in flight until the stream ends.
      const overlapping = (task: number) => {
        const path = `${h.root}/src/stream-${String(task)}.txt`;
        return Promise.resolve(
          h.vfs.mutationGuard([{ kind: 'write', path }], async () => {
            await nextTask();
            await nextTask();
            h.authority.writeFileSync(path, encoder.encode('stream'));
          }),
        );
      };
      let barrierSettled = -1;
      let task = 0;
      const replies: Promise<unknown>[] = [];
      for (; task < 20; task += 1) {
        if (task === 5) {
          void h.vfs.publicationBarrier().then(() => {
            barrierSettled = task;
          });
        }
        replies.push(overlapping(task));
        await nextTask();
      }
      await Promise.all(replies);
      expect(barrierSettled).toBeGreaterThanOrEqual(5);
      expect(barrierSettled).toBeLessThan(20);
      expect(h.fatal).toEqual([]);
    });
  });

  it('a terminal redirect of many chunks in one turn is one mutation, as behind a pending guard', async () => {
    const h = await stack();
    await nextTask();
    h.authority.writeFileSync(`${h.root}/src/chunk.txt`, encoder.encode('abc'));
    await h.vfs.publicationBarrier();
    const shell = new Shell({
      cwd: h.root,
      fileSystem: h.authority,
      mutationGuard: h.vfs.mutationGuard,
    });
    const before = h.frames.length;
    const result = await shell.run(`cat ${'src/chunk.txt '.repeat(1000)}> blob.txt`);
    expect(result.exitCode).toBe(0);
    expect(h.authority.readFileBytesSync(`${h.root}/blob.txt`)).toEqual(
      encoder.encode('abc'.repeat(1000)),
    );
    // main: the truncation, then every chunk written while its guard was pending (2 frames).
    expect(h.frames.length - before).toBeLessThanOrEqual(2);
    expect(h.fatal).toEqual([]);
  });

  it('a redirect keeps exactly the lines its loop wrote, killed or ended, idle or behind a guard', async () => {
    const h = await stack();
    await nextTask();
    const shell = new Shell({
      cwd: h.root,
      fileSystem: h.authority,
      mutationGuard: h.vfs.mutationGuard,
    });
    // `$((i+=1))` counts and prints in one command: `i` after the run is the last line written.
    const loop = (condition: string, redirect: '>' | '>>', signal?: AbortSignal) =>
      shell.run(`i=0; while ${condition}; do echo $((i+=1)); done ${redirect} blob.txt`, {
        ...(signal === undefined ? {} : { signal }),
      });
    const written = async (): Promise<number> => Number((await shell.run('echo $i')).stdout.trim());
    const lines = (count: number) =>
      Array.from({ length: count }, (_, index) => `${String(index + 1)}\n`).join('');
    const blob = () => decoder.decode(h.authority.readFileBytesSync(`${h.root}/blob.txt`));

    // Idle guard, ended: every line, once.
    expect((await loop('[ $i -lt 300 ]', '>')).exitCode).toBe(0);
    expect(blob()).toBe(lines(300));

    // Idle guard, killed: each turn's lines are in the store by the kill (a task of its own),
    // and the store holds exactly the lines written, nothing after.
    const idle = new AbortController();
    const idleRun = loop('true', '>', idle.signal);
    for (let task = 0; task < 3; task += 1) await nextTask();
    const atKill = blob();
    idle.abort();
    expect((await idleRun).exitCode).toBe(130);
    const killed = await written();
    expect(killed).toBeGreaterThan(0);
    expect(blob()).toBe(lines(killed));
    expect(atKill).toBe(lines(killed));

    // Behind a package reset (appending: the open changes nothing), ended and killed: the
    // command ends once its lines are in the store, every one once, after what was there.
    const held = gate();
    h.ahead.reset = () => held.hold();
    const reset = h.packages.dispatch({ type: 'reset', target: { root: OTHER_ROOT } });
    await held.entered;
    let endedExit = false;
    const endedRun = loop('[ $i -lt 300 ]', '>>').then((result) => {
      endedExit = true;
      return result;
    });
    for (let task = 0; task < 3; task += 1) await nextTask();
    expect(endedExit).toBe(false);
    expect(blob()).toBe(lines(killed));
    held.open();
    await reset;
    expect((await endedRun).exitCode).toBe(0);
    expect(blob()).toBe(lines(killed) + lines(300));

    const again = gate();
    h.ahead.reset = () => again.hold();
    const secondReset = h.packages.dispatch({ type: 'reset', target: { root: OTHER_ROOT } });
    await again.entered;
    const queued = new AbortController();
    let queuedExit = false;
    const queuedRun = loop('true', '>>', queued.signal).then((result) => {
      queuedExit = true;
      return result;
    });
    for (let task = 0; task < 3; task += 1) await nextTask();
    queued.abort();
    await nextTask();
    expect(queuedExit).toBe(false);
    again.open();
    await secondReset;
    expect((await queuedRun).exitCode).toBe(130);
    const queuedLines = await written();
    expect(queuedLines).toBeGreaterThan(0);
    expect(blob()).toBe(lines(killed) + lines(300) + lines(queuedLines));
    await nextTask();
    expect(blob()).toBe(lines(killed) + lines(300) + lines(queuedLines));
    expect(h.fatal).toEqual([]);
  });

  it('a write during install scripts passes the install in its turn; a settled-tree one waits', async () => {
    const h = await stack();
    const scripts = gate();
    h.ahead.install = async (_command, execution: PackageInstallExecution) => {
      await execution.duringScripts(NO_SHADOWS, () => scripts.hold());
      throw new Error('held install ends');
    };
    const install = h.packages
      .dispatch({ type: 'terminal-install', project: OTHER, argv: [] })
      .catch((error: unknown) => error);
    await scripts.entered;
    let settledApplied = false;
    const settled = h.packages.dispatch({
      type: 'guarded-mutation',
      settledTree: true,
      resolveTransitions: () => [],
      mutateNow: () => {
        settledApplied = true;
      },
    });
    expect(await turns(h.write('during-scripts.txt'))).toBe(0);
    expect(settledApplied).toBe(false);
    scripts.open();
    await install;
    await settled;
    expect(settledApplied).toBe(true);
  });

  it('an inline failure throws in its turn and leaves every queue usable', async () => {
    const h = await stack();
    await nextTask();
    const failure = new Error('apply failed');
    expect(() =>
      h.write('fails.txt', () => {
        throw failure;
      }),
    ).toThrow(failure);
    expect(h.read('fails.txt')).toBeNull();
    await nextTask();
    expect(await turns(h.write('after-failure.txt'))).toBe(0);
    await h.packages.quiesce();
    await expect(h.vfs.publicationBarrier()).resolves.toBeUndefined();
    await expect(h.playground.listRetainedScratch()).resolves.toEqual([]);
    expect(h.fatal).toEqual([]);
  });

  it('an idle write is applied before an owner write issued after it in the same turn', async () => {
    const h = await stack();
    await nextTask();
    const replies: unknown[] = [];
    h.order.length = 0;
    replies.push(h.write('guest.txt'));
    h.authority.writeFileSync(`${h.root}/src/owner.txt`, encoder.encode('owner'));
    h.order.push('owner write');
    expect(replies).toEqual([null]);
    expect(h.order).toEqual(['guest.txt applied', 'owner write']);
    expect(h.fatal).toEqual([]);
  });

  it('a write refused at the FIFO head is refused in its turn, never left admitted', async () => {
    const h = await stack();
    await nextTask();
    let applied = false;
    expect(() =>
      h.vfs.mutationGuard([{ kind: 'replace', path: 'relative' }], () => {
        applied = true;
      }),
    ).toThrow();
    expect(applied).toBe(false);
    // Nothing of it is pending: close settles at once and the next write is in its turn.
    expect(await turns(h.write('after-refusal.txt'))).toBe(0);
    await expect(h.vfs.close()).resolves.toBeUndefined();
    expect(h.fatal).toEqual([]);
  });

  it('a write from a revision listener runs after the write that published', async () => {
    const h = await stack();
    await nextTask();
    let nested: unknown;
    const unsubscribe = h.vfs.subscribeRevisions(() => {
      unsubscribe();
      h.order.push('first published');
      nested = h.write('nested.txt');
    });
    expect(h.write('first.txt')).toBeNull();
    h.order.push('first answered');
    // It arrived while the first held the FIFO: the queued path, run as the first's entry ends.
    expect(nested).toBeInstanceOf(Promise);
    await nested;
    expect(h.order.slice(-4)).toEqual([
      'first.txt applied',
      'first published',
      'nested.txt applied',
      'first answered',
    ]);
    expect(h.read('nested.txt')).toBe('nested.txt');
    expect(h.fatal).toEqual([]);
  });

  it('close waits for an admitted queued write and refuses one that arrives after it', async () => {
    const h = await stack();
    const held = gate();
    h.ahead.reset = () => held.hold();
    const reset = h.packages.dispatch({ type: 'reset', target: { root: OTHER_ROOT } });
    await held.entered;
    const queued = h.write('admitted.txt');
    expect(queued).toBeInstanceOf(Promise);
    let closed = false;
    const closing = h.vfs.close().then(() => {
      closed = true;
    });
    expect(() => h.write('late.txt')).toThrow(/ClosedHandleError|closed/i);
    await nextTask();
    expect(closed).toBe(false);
    held.open();
    await reset;
    await expect(queued).resolves.toBeNull();
    await closing;
    expect(h.read('admitted.txt')).toBe('admitted.txt');
    expect(h.read('late.txt')).toBeNull();
  });

  it('an active-project change across an inline write fails it in its turn', async () => {
    const h = await stack();
    await nextTask();
    expect(() => h.write('switched.txt', () => h.switchActive(null))).toThrow(
      /project changed during child VFS write/,
    );
  });

  it('an active-project change across a queued write fails it with both causes', async () => {
    const h = await stack();
    const held = gate();
    h.ahead.reset = () => held.hold();
    const reset = h.packages.dispatch({ type: 'reset', target: { root: OTHER_ROOT } });
    await held.entered;
    const queued = h.write('queued-switch.txt', () => {
      throw new Error('apply failed');
    });
    h.switchActive(null);
    held.open();
    await reset;
    const error = await Promise.resolve(queued).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors.map((cause: Error) => cause.message)).toEqual([
      'apply failed',
      'ClosedHandleError: Workbench project changed during child VFS write',
    ]);
  });
});
