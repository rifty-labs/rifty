import { RegistryClient } from '@riftydev/npm-client';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import type { HostCommitRequest } from '../glue/owner-vfs-protocol.ts';
import { collectSnapshot } from '../glue/vfs-snapshot-port.ts';
import {
  type OwnerPackageConfig,
  createOwnerPackageState,
} from '../workers/owner-package-state.ts';
import {
  type OwnerVfsAuthority,
  createOwnerVfsAuthorityComposition,
} from '../workers/owner-vfs-authority.ts';
import { createWorkbenchProjectVfs } from '../workers/workbench-project-vfs.ts';
import { FileConflictError, type ProjectDocumentInvalidation } from './errors.ts';
import {
  type ProjectContentTransport,
  createProjectContentTransport,
} from './project-content-transport.ts';
import type { OwnerProjectVfsFrame, PageProjectVfsFrame } from './project-vfs-protocol.ts';

const ROOT = '/.rifty/workbench/v2/projects/project-a/tree';
const SOURCE = `${ROOT}/src/main.ts`;
const TARGET = `${ROOT}/src/renamed.ts`;
const OWNER_EPOCH = 'owner-mutation-ordering';
const encoder = new TextEncoder();
const packageJson = '{"name":"owner-mutation-ordering","version":"1.0.0"}\n';
const bootstrapConfig: OwnerPackageConfig['cfg'] = {
  runtime: 'node-cli',
  root: ROOT,
  entryPath: SOURCE,
  packageName: 'owner-mutation-ordering',
  packageVersion: '1.0.0',
  installDeps: {},
  packageJson,
  seedFiles: {},
};
const packageConfig: OwnerPackageConfig = {
  cfg: bootstrapConfig,
  templateId: 'owner-mutation-ordering',
  slug: 'project-a',
  fromScratch: true,
};

type TimelineEvent =
  | {
      readonly kind: 'owner';
      readonly type: OwnerProjectVfsFrame['type'];
    }
  | {
      readonly kind: 'files';
      readonly staleReason: ProjectDocumentInvalidation | null;
      readonly paths: readonly string[];
    };

interface StructuralCase {
  readonly name: 'rename' | 'remove';
  readonly staleReason: ProjectDocumentInvalidation;
  readonly paths: readonly string[];
  request(operationId: string, expectedVersion: string): HostCommitRequest;
  mutation(treeRevision: number): object;
}

const STRUCTURAL_CASES: readonly StructuralCase[] = [
  {
    name: 'rename',
    staleReason: 'rename',
    paths: ['/src', '/src/renamed.ts'],
    request: (operationId, expectedVersion) => ({
      kind: 'rename',
      operationId,
      sourcePath: SOURCE,
      targetPath: TARGET,
      expectedSourceVersion: expectedVersion,
      expectedTargetVersion: null,
    }),
    mutation: (treeRevision) => ({
      kind: 'rename',
      treeRevision,
      sourcePath: SOURCE,
      targetPath: TARGET,
    }),
  },
  {
    name: 'remove',
    staleReason: 'delete',
    paths: ['/src'],
    request: (operationId, expectedVersion) => ({
      kind: 'remove',
      operationId,
      path: SOURCE,
      expectedVersion,
      recursive: false,
    }),
    mutation: (treeRevision) => ({
      kind: 'remove',
      treeRevision,
      path: SOURCE,
      recursive: false,
    }),
  },
];

function harness() {
  const memory = createMemoryFs();
  const composition = createOwnerVfsAuthorityComposition(memory.fsSync, {
    ownerEpoch: OWNER_EPOCH,
    initialRoots: ['/'],
  });
  const { authority, appliedMutations, installStampClaims } = composition;
  authority.mkdirSync(`${ROOT}/src`, { recursive: true });
  authority.writeFileSync(SOURCE, encoder.encode('old'));

  const packageState = createOwnerPackageState({
    initial: packageConfig,
    vfs: memory.vfs,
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

  const emitted: OwnerProjectVfsFrame[] = [];
  const timeline: TimelineEvent[] = [];
  const buffered: OwnerProjectVfsFrame[] = [];
  const backgroundFailures: unknown[] = [];
  let transport: ProjectContentTransport | null = null;
  let requestSequence = 0;

  const vfs = createWorkbenchProjectVfs({
    projectRoot: ROOT,
    publicRoot: '/home/project',
    authority,
    appliedMutations,
    packageMutations: packageState.mutations,
    durability: 'ephemeral',
    fatal: (error) => backgroundFailures.push(error),
    emit(frame) {
      emitted.push(frame);
      timeline.push({ kind: 'owner', type: frame.type });
      if (transport === null) buffered.push(frame);
      else transport.accept(frame);
    },
  });

  const createdTransport = createProjectContentTransport({
    projectRoot: ROOT,
    send(frame: PageProjectVfsFrame) {
      const handled = vfs.handleFrame(frame);
      if (handled !== undefined) {
        void handled.catch((error: unknown) => backgroundFailures.push(error));
      }
      return true;
    },
    isAlive: () => true,
    generateRequestId: () => `owner-ordering-${String(++requestSequence)}`,
    commitTimeoutMs: 1_000,
  });
  transport = createdTransport;
  for (const frame of buffered) createdTransport.accept(frame);
  buffered.length = 0;

  return {
    authority,
    emitted,
    timeline,
    backgroundFailures,
    transport: createdTransport,
    vfs,
  };
}

async function observeFiles(h: ReturnType<typeof harness>) {
  const content = await h.transport.ready;
  expect(h.emitted[0]).toEqual({
    type: 'workbench:project-vfs-snapshot',
    frame: collectSnapshot(h.authority, ROOT),
  });
  const document = await content.documents.open('/src/main.ts');
  const unsubscribe = content.files.subscribe((snapshot) => {
    h.timeline.push({
      kind: 'files',
      staleReason: document.snapshot().staleReason,
      paths: snapshot.entries.map((entry) => entry.path),
    });
  });
  h.timeline.length = 0;
  return { content, document, unsubscribe };
}

function requiredVersion(authority: OwnerVfsAuthority, path: string): string {
  const version = authority.versionOf(path);
  if (version === null) throw new Error(`test version missing for ${path}`);
  return version;
}

async function handleHostCommit(
  h: ReturnType<typeof harness>,
  request: HostCommitRequest,
): Promise<void> {
  await h.vfs.handleFrame({ type: 'rifty:owner-vfs-commit', request });
  expect(h.backgroundFailures).toEqual([]);
}

describe.each(STRUCTURAL_CASES)('owner-applied $name ordering', (scenario) => {
  it('invalidates Documents before Files reflection and emits the host ACK last', async () => {
    const h = harness();
    const observed = await observeFiles(h);
    const beforeRevision = h.authority.treeRevision;
    const request = scenario.request(
      `owner-${scenario.name}`,
      requiredVersion(h.authority, SOURCE),
    );
    const emittedBefore = h.emitted.length;

    await handleHostCommit(h, request);

    const treeRevision = beforeRevision + 1;
    const terminal = h.emitted.at(-1);
    if (terminal?.type !== 'rifty:owner-vfs-commit-ack') {
      throw new Error('host commit terminal was not emitted');
    }
    expect.soft(h.authority.treeRevision).toBe(treeRevision);
    expect.soft(terminal).toMatchObject({
      type: 'rifty:owner-vfs-commit-ack',
      operationId: request.operationId,
      ok: true,
      ack: { ownerEpoch: OWNER_EPOCH, treeRevision },
    });
    expect.soft(h.emitted.slice(emittedBefore)).toEqual([
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: beforeRevision,
        mutations: [scenario.mutation(treeRevision)],
        frame: collectSnapshot(h.authority, ROOT),
      },
      terminal,
    ]);
    expect.soft(h.timeline).toEqual([
      { kind: 'owner', type: 'workbench:project-vfs-state' },
      {
        kind: 'files',
        staleReason: scenario.staleReason,
        paths: scenario.paths,
      },
      { kind: 'owner', type: 'rifty:owner-vfs-commit-ack' },
    ]);
    expect.soft(observed.document.snapshot()).toMatchObject({
      staleReason: scenario.staleReason,
      dirty: false,
      closed: false,
    });

    observed.unsubscribe();
  });
});

describe('owner-applied no-op ordering', () => {
  it('reflects the same revision without invalidating Documents or notifying Files', async () => {
    const h = harness();
    const observed = await observeFiles(h);
    const treeRevision = h.authority.treeRevision;
    const version = requiredVersion(h.authority, SOURCE);
    const request: HostCommitRequest = {
      kind: 'rename',
      operationId: 'owner-same-path-rename',
      sourcePath: SOURCE,
      targetPath: SOURCE,
      expectedSourceVersion: version,
      expectedTargetVersion: version,
    };
    const emittedBefore = h.emitted.length;

    await handleHostCommit(h, request);

    const terminal = h.emitted.at(-1);
    if (terminal?.type !== 'rifty:owner-vfs-commit-ack') {
      throw new Error('no-op terminal was not emitted');
    }
    expect.soft(h.authority.treeRevision).toBe(treeRevision);
    expect.soft(h.emitted.slice(emittedBefore)).toEqual([
      {
        type: 'workbench:project-vfs-state',
        fromTreeRevision: treeRevision,
        mutations: [],
        frame: collectSnapshot(h.authority, ROOT),
      },
      terminal,
    ]);
    expect.soft(h.timeline).toEqual([
      { kind: 'owner', type: 'workbench:project-vfs-state' },
      { kind: 'owner', type: 'rifty:owner-vfs-commit-ack' },
    ]);
    expect.soft(observed.document.snapshot()).toMatchObject({
      staleReason: null,
      dirty: false,
      closed: false,
    });
    expect
      .soft(observed.content.files.snapshot().entries.map((entry) => entry.path))
      .toEqual(['/src', '/src/main.ts']);

    observed.unsubscribe();
  });
});

describe('guest file publication', () => {
  it('reflects guest writes without losing unrelated bytes, versions, or a racing edit', async () => {
    const h = harness();
    const { document, content, unsubscribe } = await observeFiles(h);
    document.replace('local');
    const before = content.files.snapshot().entries;
    const parent = before.find((entry) => entry.path === '/src');
    const unrelated = `${ROOT}/src/other.ts`;
    const write = async (path: string, text: string) => {
      await h.vfs.mutationGuard([{ kind: 'write', path }], () => {
        h.authority.writeFileSync(path, encoder.encode(text));
      });
    };
    await write(unrelated, 'other');
    const after = content.files.snapshot().entries;
    expect(after.find((entry) => entry.path === '/src')?.version).not.toEqual(parent?.version);
    expect(after.find((entry) => entry.path === '/src/main.ts')).toEqual(
      before.find((entry) => entry.path === '/src/main.ts'),
    );
    await write(SOURCE, 'guest');
    const read = await content.files.readFile('/src/main.ts');
    expect(read.bytes).toEqual(encoder.encode('guest'));
    expect(
      content.files.snapshot().entries.find((entry) => entry.path === '/src/main.ts'),
    ).toMatchObject({ version: read.version, size: 5 });
    expect(document.snapshot()).toMatchObject({ dirty: true, bytes: encoder.encode('local') });
    await expect(document.save()).rejects.toBeInstanceOf(FileConflictError);
    expect(h.authority.readFileBytesSync(SOURCE)).toEqual(encoder.encode('guest'));
    h.authority.rmSync(SOURCE, {});
    await h.vfs.publicationBarrier();
    expect(document.snapshot().staleReason).toBe('delete');
    expect((await content.files.readFile('/src/other.ts')).bytes).toEqual(encoder.encode('other'));
    expect(h.backgroundFailures).toEqual([]);
    unsubscribe();
    await document.close({ dirty: 'discard' });
    await content.close();
    await h.vfs.close();
  });
});

describe.each(STRUCTURAL_CASES)('guest $name under a nested excluded directory', (scenario) => {
  it('invalidates the open document before Files and reflects the version before guard settlement', async () => {
    const h = harness();
    const { files, documents } = await h.transport.ready;
    const dir = `${ROOT}/src/node_modules`;
    const path = `${dir}/main.ts`;
    const targetPath = `${dir}/moved.ts`;
    h.authority.mkdirSync(dir, {});
    h.authority.writeFileSync(path, encoder.encode('old'));
    await h.vfs.publicationBarrier();
    const doc = await documents.open('/src/node_modules/main.ts');
    const seen: { version?: string; stale: ProjectDocumentInvalidation | null }[] = [];
    const detach = files.subscribe((snapshot) =>
      seen.push({
        version: snapshot.entries.find((entry) => entry.path === '/src')?.version,
        stale: doc.snapshot().staleReason,
      }),
    );
    if (scenario.name === 'rename') {
      await h.vfs.mutationGuard([{ kind: 'rename', sourcePath: path, targetPath }], () =>
        h.authority.renameSync(path, targetPath),
      );
    } else {
      await h.vfs.mutationGuard([{ kind: 'rm', path }], () => h.authority.rmSync(path, {}));
    }
    expect(h.emitted.at(-1)).toMatchObject({ frame: { type: 'dir-versions' } });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.stale).toBeNull();
    expect(seen[1]?.stale).toBe(scenario.staleReason);
    expect(seen[1]?.version).not.toBe(seen[0]?.version);
    expect(seen[1]?.version).toBe(
      (await files.readdir('/')).find((entry) => entry.path === '/src')?.version,
    );
    detach();
    await h.vfs.close();
  });
});
