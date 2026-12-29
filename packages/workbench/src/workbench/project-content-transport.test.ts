import { describe, expect, it, vi } from 'vitest';
import type { HostCommitRequest } from '../glue/owner-vfs-protocol.ts';
import { VfsCommitProtocolError } from '../glue/owner-vfs-protocol.ts';
import type { VfsSnapshotFrame } from '../glue/vfs-snapshot-port.ts';
import { ProjectFileOperationError } from './errors.ts';
import { createProjectContentTransport } from './project-content-transport.ts';
import type {
  OwnerProjectVfsFrame,
  PageProjectVfsFrame,
  ProjectVfsAppliedMutation,
} from './project-vfs-protocol.ts';

const ROOT = '/.rifty/workbench/v2/projects/project-a/tree';
const OWNER = 'owner-a';
const encoder = new TextEncoder();

function snapshot(
  revision: number,
  text = 'initial',
  ownerEpoch = OWNER,
  root = ROOT,
): VfsSnapshotFrame {
  const content = encoder.encode(text);
  return {
    type: 'snapshot',
    root,
    ownerEpoch,
    treeRevision: revision,
    nodeModulesPresent: false,
    entries: [
      { path: `${root}/src`, kind: 'dir', size: 0, version: `dir-v${revision}` },
      {
        path: `${root}/src/main.ts`,
        kind: 'file',
        size: content.byteLength,
        content,
        version: `file-v${revision}`,
      },
    ],
  };
}

function harness() {
  const sent: PageProjectVfsFrame[] = [];
  const protocolErrors: VfsCommitProtocolError[] = [];
  let alive = true;
  let sequence = 0;
  const transport = createProjectContentTransport({
    projectRoot: ROOT,
    send(frame) {
      sent.push(structuredClone(frame));
      return true;
    },
    isAlive: () => alive,
    generateRequestId: () => `transport-${String(++sequence)}`,
    commitTimeoutMs: 1_000,
    reportProtocolError: (error) => protocolErrors.push(error),
  });
  return {
    transport,
    sent,
    protocolErrors,
    setAlive(value: boolean) {
      alive = value;
    },
    acceptSnapshot(frame = snapshot(1)) {
      transport.accept({ type: 'workbench:project-vfs-snapshot', frame });
    },
    acceptState(
      frame = snapshot(2, 'next'),
      fromTreeRevision = 1,
      mutations: readonly ProjectVfsAppliedMutation[] = [],
    ) {
      transport.accept({
        type: 'workbench:project-vfs-state',
        fromTreeRevision,
        mutations,
        frame,
      });
    },
  };
}

function commitFrame(sent: readonly PageProjectVfsFrame[]) {
  const frame = sent.find(
    (
      candidate,
    ): candidate is Extract<PageProjectVfsFrame, { readonly type: 'rifty:owner-vfs-commit' }> =>
      candidate.type === 'rifty:owner-vfs-commit',
  );
  if (frame === undefined) throw new Error('missing commit frame');
  return frame;
}

describe('ProjectContentTransport', () => {
  it.each(['snapshot', 'file-update'] as const)(
    'rejects a reserved path in a %s state even without a Files subscriber',
    async (type) => {
      const h = harness();
      h.acceptSnapshot();
      const { files } = await h.transport.ready;
      const { root, ownerEpoch, treeRevision } = snapshot(2);
      const entries = [
        {
          path: `${root}/.rifty`,
          kind: 'file' as const,
          size: 0,
          content: new Uint8Array(),
          version: 'v2',
        },
      ];
      const body = { root, ownerEpoch, treeRevision, entries };
      expect(() =>
        h.transport.accept({
          type: 'workbench:project-vfs-state',
          fromTreeRevision: 1,
          mutations: [],
          frame:
            type === 'snapshot' ? { ...body, type, nodeModulesPresent: false } : { ...body, type },
        }),
      ).toThrow(VfsCommitProtocolError);
      await expect(files.readFile('/src/main.ts')).rejects.toBeInstanceOf(
        ProjectFileOperationError,
      );
    },
  );

  // Corrupt input must end this mirror lifetime before any partial state is observable.
  it.each([
    'missing ancestor',
    'foreign branch',
    'excluded directory as leaf',
    'over directory',
    'the revision it has',
    'structural fact',
    'foreign epoch',
    'foreign root',
    'wrong baseline',
    'reused version',
    'absent parent',
    'omitted small file',
  ] as const)('rejects a malformed file update (%s) and disconnects', async (fault) => {
    const h = harness();
    h.acceptSnapshot();
    const { files } = await h.transport.ready;
    const seen: number[] = [];
    files.subscribe((s) => seen.push(s.entries.length));
    const { entries } = snapshot(2, 'changed');
    const [dir, file] = entries;
    if (!dir || !file) throw new Error('missing fixture entries');
    const changed = () => {
      switch (fault) {
        case 'missing ancestor':
          return [file];
        case 'foreign branch':
          return [dir, { ...file, path: `${ROOT}/elsewhere/a` }];
        case 'excluded directory as leaf':
          return [dir, { ...dir, path: `${dir.path}/node_modules` }];
        case 'over directory':
          return [{ ...file, path: dir.path }];
        case 'reused version':
          return [dir, { ...file, version: 'file-v1' }];
        case 'absent parent':
          return [
            { ...dir, path: `${ROOT}/missing` },
            { ...file, path: `${ROOT}/missing/a` },
          ];
        case 'omitted small file':
          return [
            dir,
            {
              kind: 'file' as const,
              path: file.path,
              version: 'v2',
              size: 7,
              contentOmitted: 'size-cap' as const,
            },
          ];
        default:
          return entries;
      }
    };
    expect(() =>
      h.transport.accept({
        type: 'workbench:project-vfs-state',
        fromTreeRevision: fault === 'wrong baseline' ? 0 : 1,
        mutations:
          fault === 'structural fact' ? [{ kind: 'reset', treeRevision: 2, rootPath: ROOT }] : [],
        frame: {
          type: 'file-update',
          root: fault === 'foreign root' ? '/other' : ROOT,
          ownerEpoch: fault === 'foreign epoch' ? 'other' : OWNER,
          treeRevision: fault === 'the revision it has' || fault === 'wrong baseline' ? 1 : 2,
          entries: changed(),
        },
      }),
    ).toThrow(VfsCommitProtocolError);
    expect(seen).toEqual([2, 0]);
    await expect(files.readFile('/src/main.ts')).rejects.toBeInstanceOf(ProjectFileOperationError);
    expect(h.sent).toEqual([{ type: 'workbench:project-vfs-snapshot-request' }]);
  });

  // MessagePort slow-peer row: elapsed local time cannot prove the live owner
  // failed. The original request stays singular and its exact late snapshot wins.
  it('keeps a slow live initial snapshot pending without replay until its exact reply', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      let settled = false;
      void h.transport.ready.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      expect(h.sent).toEqual([{ type: 'workbench:project-vfs-snapshot-request' }]);

      h.acceptSnapshot();
      await expect(h.transport.ready).resolves.toBeDefined();
      expect(h.protocolErrors).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  // File and directory reads are sibling correlation tiers. Neither gains a
  // replay/cancel twin merely because the live owner is slow.
  it('keeps slow live atomic reads pending without replay until exact late replies', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.acceptSnapshot();
      const content = await h.transport.ready;
      const readingFile = content.files.readFile('/src/main.ts');
      const readingDirectory = content.files.readdir('/src');
      let fileSettled = false;
      let directorySettled = false;
      void readingFile.then(
        () => {
          fileSettled = true;
        },
        () => {
          fileSettled = true;
        },
      );
      void readingDirectory.then(
        () => {
          directorySettled = true;
        },
        () => {
          directorySettled = true;
        },
      );
      expect(h.sent.slice(-2)).toEqual([
        {
          type: 'workbench:project-vfs-read-file',
          requestId: 'transport-1',
          path: `${ROOT}/src/main.ts`,
        },
        {
          type: 'workbench:project-vfs-read-directory',
          requestId: 'transport-2',
          path: `${ROOT}/src`,
        },
      ]);
      const admittedFrames = h.sent.length;

      await vi.advanceTimersByTimeAsync(10_000);
      expect({ fileSettled, directorySettled }).toEqual({
        fileSettled: false,
        directorySettled: false,
      });
      expect(h.sent).toHaveLength(admittedFrames);

      h.transport.accept({
        type: 'workbench:project-vfs-read-directory-result',
        requestId: 'transport-2',
        ok: true,
        ownerEpoch: OWNER,
        treeRevision: 1,
        entries: [
          {
            path: `${ROOT}/src/main.ts`,
            kind: 'file',
            size: 7,
            version: 'file-v1',
          },
        ],
      });
      h.transport.accept({
        type: 'workbench:project-vfs-read-file-result',
        requestId: 'transport-1',
        ok: true,
        ownerEpoch: OWNER,
        treeRevision: 1,
        entry: {
          path: `${ROOT}/src/main.ts`,
          kind: 'file',
          size: 4,
          content: encoder.encode('late'),
          version: 'file-v1',
        },
      });
      await expect(readingFile).resolves.toMatchObject({
        path: '/src/main.ts',
        bytes: encoder.encode('late'),
      });
      await expect(readingDirectory).resolves.toMatchObject([
        { path: '/src/main.ts', kind: 'file', size: 7 },
      ]);
      expect(h.protocolErrors).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('requests and awaits the first exact snapshot', async () => {
    const h = harness();
    expect(h.sent).toEqual([{ type: 'workbench:project-vfs-snapshot-request' }]);
    let ready = false;
    void h.transport.ready.then(() => {
      ready = true;
    });
    await Promise.resolve();
    expect(ready).toBe(false);

    h.acceptSnapshot();
    const content = await h.transport.ready;
    const initial = content.files.snapshot();
    expect(initial).toMatchObject({
      excludedDirectoryNames: ['node_modules', '.git', 'dist'],
      entries: [
        { path: '/src', kind: 'dir', size: 0 },
        { path: '/src/main.ts', kind: 'file', size: 7 },
      ],
    });
    const initialFile = initial.entries.find((entry) => entry.path === '/src/main.ts');
    if (initialFile === undefined) throw new Error('initial file version missing');
    expect(initialFile.version).not.toBe('file-v1');
    expect(initialFile.version).not.toContain(OWNER);
  });

  it('correlates atomic reads by request, path, owner, and revision without public leakage', async () => {
    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;

    const reading = content.files.readFile('/src/main.ts');
    expect(h.sent.at(-1)).toEqual({
      type: 'workbench:project-vfs-read-file',
      requestId: 'transport-1',
      path: `${ROOT}/src/main.ts`,
    });
    h.transport.accept({
      type: 'workbench:project-vfs-read-file-result',
      requestId: 'transport-1',
      ok: true,
      ownerEpoch: OWNER,
      treeRevision: 1,
      entry: {
        path: `${ROOT}/src/main.ts`,
        kind: 'file',
        size: 6,
        content: encoder.encode('atomic'),
        version: 'atomic-v1',
      },
    });
    const read = await reading;
    expect(read).toMatchObject({ path: '/src/main.ts', bytes: encoder.encode('atomic') });
    expect(read.version).not.toBe('atomic-v1');
    expect(read.version).not.toContain(OWNER);

    const mismatched = content.files.readFile('/src/main.ts');
    expect(() =>
      h.transport.accept({
        type: 'workbench:project-vfs-read-file-result',
        requestId: 'transport-2',
        ok: true,
        ownerEpoch: OWNER,
        treeRevision: 2,
        entry: {
          path: `${ROOT}/src/other.ts`,
          kind: 'file',
          size: 5,
          content: encoder.encode('wrong'),
          version: 'other-v2',
        },
      }),
    ).toThrow('Project VFS read-file result did not match its request');
    await expect(mismatched).rejects.toBeInstanceOf(ProjectFileOperationError);
    await expect(mismatched).rejects.not.toHaveProperty('ownerEpoch');
  });

  it('reuses the exact client/coordinator path through ACK, reflection, and durability', async () => {
    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;
    const expectedVersion = content.files
      .snapshot()
      .entries.find((entry) => entry.path === '/src/main.ts')?.version;
    if (expectedVersion === undefined) throw new Error('initial file version missing');
    const writing = content.files.writeFile('/src/main.ts', encoder.encode('next'), {
      expectedVersion,
    });
    const commit = commitFrame(h.sent);
    const request = commit.request as Extract<HostCommitRequest, { readonly kind: 'write' }>;
    expect(request).toMatchObject({
      kind: 'write',
      path: `${ROOT}/src/main.ts`,
      expectedVersion: 'file-v1',
    });
    const ack = {
      operationId: request.operationId,
      ownerEpoch: OWNER,
      treeRevision: 2,
      versions: [{ path: request.path, version: 'file-v2' }],
    } as const;
    const terminal = {
      type: 'rifty:owner-vfs-commit-ack',
      operationId: request.operationId,
      ok: true,
      ack,
    } as const;
    h.transport.accept(terminal);
    h.acceptState(snapshot(2, 'next'));
    await Promise.resolve();
    expect(h.sent.at(-1)).toEqual({
      type: 'rifty:owner-vfs-durability',
      barrierId: 'transport-1',
      ownerEpoch: OWNER,
      treeRevision: 2,
    });
    h.transport.accept({
      type: 'rifty:owner-vfs-durability-ack',
      barrierId: 'transport-1',
      ok: true,
      receipt: { ownerEpoch: OWNER, treeRevision: 2, durability: 'durable' },
    });
    const result = await writing;
    expect(result.path).toBe('/src/main.ts');
    expect(result.version).not.toBe('file-v2');
    expect(result.version).not.toContain(OWNER);
    expect(content.files.snapshot().entries).toContainEqual({
      path: '/src/main.ts',
      kind: 'file',
      size: 4,
      version: result.version,
    });
  });

  it('drains an admitted commit through durability before content close resolves', async () => {
    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;
    const expectedVersion = content.files
      .snapshot()
      .entries.find((entry) => entry.path === '/src/main.ts')?.version;
    if (expectedVersion === undefined) throw new Error('initial file version missing');
    const writing = content.files.writeFile('/src/main.ts', encoder.encode('next'), {
      expectedVersion,
    });
    const commit = commitFrame(h.sent);
    const request = commit.request as Extract<HostCommitRequest, { readonly kind: 'write' }>;
    const closing = content.close();
    let closed = false;
    void closing.then(() => {
      closed = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(closed).toBe(false);

    const terminal = {
      type: 'rifty:owner-vfs-commit-ack',
      operationId: request.operationId,
      ok: true,
      ack: {
        operationId: request.operationId,
        ownerEpoch: OWNER,
        treeRevision: 2,
        versions: [{ path: request.path, version: 'file-v2' }],
      },
    } as const;
    h.transport.accept(terminal);
    h.acceptState(snapshot(2, 'next'));
    await Promise.resolve();
    expect(closed).toBe(false);
    expect(h.sent.at(-1)).toEqual({
      type: 'rifty:owner-vfs-durability',
      barrierId: 'transport-1',
      ownerEpoch: OWNER,
      treeRevision: 2,
    });

    h.transport.accept({
      type: 'rifty:owner-vfs-durability-ack',
      barrierId: 'transport-1',
      ok: true,
      receipt: { ownerEpoch: OWNER, treeRevision: 2, durability: 'durable' },
    });
    const result = await writing;
    expect(result.path).toBe('/src/main.ts');
    expect(result.version).not.toBe('file-v2');
    expect(result.version).not.toContain(OWNER);
    await expect(closing).resolves.toBeUndefined();
    expect(closed).toBe(true);
  });

  it('disconnect rejects readiness and pending reads, fences the client, and clears the mirror', async () => {
    const unopened = harness();
    unopened.setAlive(false);
    unopened.transport.disconnect();
    await expect(unopened.transport.ready).rejects.toThrow('Project content transport is closed');

    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;
    const readingFile = content.files.readFile('/src/main.ts');
    const readingDirectory = content.files.readdir('/src');
    h.setAlive(false);
    h.transport.disconnect();
    await expect(readingFile).rejects.toBeInstanceOf(ProjectFileOperationError);
    await expect(readingDirectory).rejects.toBeInstanceOf(ProjectFileOperationError);
    expect(content.files.snapshot().entries).toEqual([]);
    await expect(content.files.mkdir('/later', { expectedVersion: null })).rejects.toBeInstanceOf(
      ProjectFileOperationError,
    );
  });

  it('fatally rejects a snapshot for another root before binding readiness', async () => {
    const h = harness();
    let rejected = false;
    void h.transport.ready.catch(() => {
      rejected = true;
    });
    const wrong: OwnerProjectVfsFrame = {
      type: 'workbench:project-vfs-snapshot',
      frame: snapshot(1, 'wrong', OWNER, '/other/project'),
    };
    expect(() => h.transport.accept(wrong)).toThrow('Project VFS snapshot root mismatch');
    await Promise.resolve();
    expect(rejected).toBe(true);
  });

  it.each([
    { name: 'same owner', frame: snapshot(2, 'duplicate') },
    { name: 'foreign owner', frame: snapshot(2, 'foreign', 'retired-owner') },
  ])('fatally disconnects a duplicate initial snapshot from $name', async ({ frame }) => {
    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;

    expect(() => h.acceptSnapshot(frame)).toThrow(VfsCommitProtocolError);
    expect(content.files.snapshot().entries).toEqual([]);
    await expect(content.files.readFile('/src/main.ts')).rejects.toBeInstanceOf(
      ProjectFileOperationError,
    );
  });

  it.each([
    {
      name: 'skipped prior revision',
      fromTreeRevision: 0,
      frame: snapshot(2),
    },
    {
      name: 'foreign owner',
      fromTreeRevision: 1,
      frame: snapshot(2, 'foreign', 'retired-owner'),
    },
    {
      name: 'foreign root',
      fromTreeRevision: 1,
      frame: snapshot(2, 'foreign', OWNER, '/other/project'),
    },
    {
      name: 'final revision below prior revision',
      fromTreeRevision: 2,
      frame: snapshot(1),
    },
  ])(
    'fatally disconnects an invalid owner state with $name',
    async ({ frame, fromTreeRevision }) => {
      const h = harness();
      h.acceptSnapshot();
      const content = await h.transport.ready;

      expect(() => h.acceptState(frame, fromTreeRevision)).toThrow(VfsCommitProtocolError);
      expect(content.files.snapshot().entries).toEqual([]);
      await expect(content.files.readFile('/src/main.ts')).rejects.toBeInstanceOf(
        ProjectFileOperationError,
      );
    },
  );

  // Fault class: corrupt-input. A malformed state uses the same fatal fence as
  // a well-shaped but out-of-order state; the page never preserves a live mirror.
  it('fatally disconnects a malformed owner state before applying it', async () => {
    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;
    const malformed = {
      type: 'workbench:project-vfs-state',
      fromTreeRevision: 1,
      mutations: [
        {
          kind: 'remove',
          treeRevision: 2,
          path: `${ROOT}/src/main.ts`,
          recursive: 'yes',
        },
      ],
      frame: snapshot(2),
    } as unknown as OwnerProjectVfsFrame;

    expect(() => h.transport.accept(malformed)).toThrow(VfsCommitProtocolError);
    expect(content.files.snapshot().entries).toEqual([]);
    await expect(content.files.readFile('/src/main.ts')).rejects.toBeInstanceOf(
      ProjectFileOperationError,
    );
  });

  it('turns an owner fatal frame into a reset fence and transport disconnect', async () => {
    const h = harness();
    h.acceptSnapshot();
    const content = await h.transport.ready;
    const opening = content.documents.open('/src/main.ts');
    h.transport.accept({
      type: 'workbench:project-vfs-read-file-result',
      requestId: 'transport-1',
      ok: true,
      ownerEpoch: OWNER,
      treeRevision: 1,
      entry: {
        path: `${ROOT}/src/main.ts`,
        kind: 'file',
        size: 7,
        content: encoder.encode('initial'),
        version: 'file-v1',
      },
    });
    const document = await opening;

    h.transport.accept({
      type: 'workbench:project-vfs-fatal',
      error: { name: 'OwnerStateError', message: 'state delivery failed' },
    });

    expect(h.protocolErrors).toHaveLength(1);
    expect(h.protocolErrors[0]).toBeInstanceOf(VfsCommitProtocolError);
    expect(document.snapshot()).toMatchObject({ staleReason: 'reset', closed: false });
    expect(content.files.snapshot().entries).toEqual([]);
    await expect(content.files.readFile('/src/main.ts')).rejects.toBeInstanceOf(
      ProjectFileOperationError,
    );
  });
});

describe('corrupt directory version updates', () => {
  const dir = { path: `${ROOT}/src`, kind: 'dir' as const, size: 0, version: 'dir-v2' };
  const nested = { ...dir, path: `${dir.path}/nested` };
  it.each([
    ['empty', []],
    ['missing parent', [nested]],
    ['absent child', [dir, nested]],
    ['duplicate', [dir, dir]],
    ['excluded', [dir, { ...dir, path: `${dir.path}/dist` }]],
    ['file', snapshot(2).entries],
    ['unchanged', [{ ...dir, version: 'dir-v1' }]],
    ['wrong kind', [dir, { ...dir, path: `${dir.path}/main.ts` }]],
    ['stale revision', [dir]],
    ['wrong baseline', [dir]],
    ['reset', [dir]],
    ['visible removal', [dir]],
    ['missing rename target ancestor', [dir]],
  ] as const)('disconnects before reflecting a partial change for %s', async (fault, entries) => {
    const h = harness();
    h.acceptSnapshot();
    const { files } = await h.transport.ready;
    const seen: number[] = [];
    files.subscribe((snapshot) => seen.push(snapshot.entries.length));
    const mutations: ProjectVfsAppliedMutation[] = [];
    if (fault === 'reset') mutations.push({ kind: 'reset', treeRevision: 2, rootPath: ROOT });
    if (fault === 'visible removal')
      mutations.push({ kind: 'remove', treeRevision: 2, path: dir.path, recursive: true });
    if (fault === 'missing rename target ancestor')
      mutations.push({
        kind: 'rename',
        treeRevision: 2,
        sourcePath: `${dir.path}/dist/a`,
        targetPath: `${nested.path}/dist/b`,
      });
    expect(() =>
      h.transport.accept({
        type: 'workbench:project-vfs-state',
        fromTreeRevision: fault === 'wrong baseline' ? 0 : 1,
        mutations,
        frame: {
          type: 'dir-versions',
          root: ROOT,
          ownerEpoch: OWNER,
          treeRevision: fault === 'stale revision' ? 1 : 2,
          entries,
        },
      }),
    ).toThrow(VfsCommitProtocolError);
    expect(seen).toEqual([2, 0]);
    await expect(files.readFile('/src/main.ts')).rejects.toBeInstanceOf(ProjectFileOperationError);
  });
});
