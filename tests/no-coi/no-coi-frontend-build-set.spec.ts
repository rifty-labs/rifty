import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { NO_COI_START_IO } from '../../tools/checks/no-coi-start-io.mjs';
import {
  inputs,
  manifestText,
  noCompressedSizeConfig,
  sources,
  stderrHead,
} from './fixtures/frontend-build-project.ts';
import { repoPath } from './fixtures/repo-path.ts';
import { expect, test } from './fixtures/test.ts';

/**
 * The frontend-build set (epic no-coi-composable-sandbox, map item 5): a no-COI sandbox applies the
 * dependency snapshot of a Vite 7 project, `runBin vite build`, memory storage, no registry: `dist/`
 * byte-equal to real Node's. Then, per capability, which source files of it the owner realm
 * requested from its first module until built: some if composed, none if left out.
 *
 * Owner realm's requests: each realm has its own Resource Timing buffer; the owner Worker's is
 * read through the native `WorkerGlobalScope` getter (its `globalThis.performance` is Node's). The
 * page's are in the page's buffer, a child's in the child's. The owner's also holds the child
 * Worker's script and the child module the owner caches for its children (its composition's
 * `childEntry`: the set's `no-coi-frontend-build-child.ts` and its zlib group) with all it imports: a
 * capability that module imports stays in its owner row.
 *
 * Rows: a pinned list (`STILL_FETCHED`), not `test.fail`: each row is a plain assertion over one
 * run whose build, `dist` and buffer were asserted first; `test.fail` would count a broken build as
 * the expected failure.
 * Node ran the lock's native esbuild 0.28.2 and Rollup 4.70.1; rifty its no-COI substitutes,
 * esbuild-wasm 0.28.0 and `@rollup/wasm-node` 4.70.1.
 * The same set without zlib (the worker's `?zlib=none`: `zlibAbsent` in owner and child; user,
 * 2026-12-19: zlib is the host's choice): a project with `build.reportCompressedSize: false` builds
 * as Node's; under Vite's default config the build ends as Node's does when `zlib.gzip` throws there.
 * Web streams are left out of every run: rifty's own I/O reads the host's classes (ADR-0621
 * amendment 2026-12-26), the snapshot as gzip rifty decompresses and as the tar a Brotli one decodes to,
 * and each VFS's `openReadable` the owner realm reads to the end once built.
 */
const root = process.cwd().replaceAll('\\', '/');
const CHILD_MODULE = 'tests/no-coi/fixtures/no-coi-frontend-build-child.ts';
const PROGRAM_MODULE = 'tests/no-coi/fixtures/no-coi-frontend-build-program.ts';
const WORKER = 'tests/no-coi/fixtures/no-coi-frontend-build-worker.ts';

/**
 * Source files that make each capability, as repo paths. Start: the cut plan's attribution
 * (`caps.mjs`), owner realm only (no SW files). Not net: `io/src/preview-protocol.ts`, re-exported
 * by io's index. Not shell: exec lookup, which stays with child processes (cut plan §3 PR 5): the
 * executor over it (`exec-commands.ts`; sh is a part handed in), `#!`/PATH (`executable-file.ts`,
 * `program-dirs.ts`) and the names it reads (`command-names.ts`). Exec lookup imports nothing of the
 * shell; what it starts as sh, sh preflights (`sh-file.ts`, shell). npm installer as
 * #934's packed guard draws it: every npm-client source but what reads an installed tree, a new
 * file the installer's until listed.
 * QuickJS's prebundled deps need no pattern: only `builtins/vm/` imports them.
 * zlib: the engine and its WASM, the group and `node:zlib`'s module; io's lib/zlib.js
 * (`node-zlib.js`), `createNodeZlib` and the constants table (ADR-0616: only what composes zlib imports them).
 * fetch: Node's (undici's classes, its network, the installer that composes it in a generic realm).
 * Not what every realm keeps around it (`fetch-globals.ts`: the host's fetch, web streams, the
 * streaming-Wasm ceiling), nor io's `host-fetch.ts` (rifty's own resource I/O).
 * readline: Node's lib/readline (generated), its bindings and string width, the group.
 * web streams: Node's (generated), their binding over the root core, `node:stream/web`'s module,
 * their transfer between realms, the group. Not what rifty's own I/O reads (the host's classes).
 */
const CAPABILITIES = {
  net: [
    /^packages\/net\/src\/(?!sqlite\/)/,
    /^packages\/workbench\/src\/workers\/(?:resident-node-entry|no-coi-net)\.ts$/,
  ],
  shell: [
    /^packages\/shell\/src\/(?!commands\/_?git|(?:exec-commands|executable-file|program-dirs|command-names)\.ts$)/,
    /^packages\/workbench\/src\/workers\/no-coi-project-(?:command|shell)\.ts$/,
    /^packages\/workbench\/src\/glue\/run-nested-shell-command\.ts$/,
  ],
  'OPFS storage': [/^packages\/vfs\/src\/opfs/],
  vm: [
    /^packages\/runtime-js\/src\/builtins\/vm\/(?!callsite-projection\.ts$|engine-name\.ts$)/,
    /^packages\/runtime-js\/src\/builtins\/groups\/vm\.ts$/,
  ],
  WASI: [
    /^packages\/runtime-wasi\/src\//,
    /^packages\/runtime-js\/src\/builtins\/(?:wasi|groups\/wasi)\.ts$/,
  ],
  'npm installer': [
    /^packages\/npm-client\/src\/(?!(?:installed|package-bin|lockfile-lookup|dep-snapshot-envelope|tarball-integrity|semver|npm-alias|overrides|internal\/shadow\/(?:planner|registry-projection|schema-one-identity|admission|runtime-tier))\.ts$)/,
    /^packages\/workbench\/src\/(?:glue\/(?:registry-fetch|npm-shell-command)|workers\/no-coi-(?:toolchain-install|install-claims))\.ts$/,
  ],
  zlib: [
    /^packages\/runtime-js\/src\/zlib-engine\//,
    /^packages\/runtime-js\/src\/builtins\/(?:groups\/)?zlib\.ts$/,
    /^packages\/io\/src\/streams\/(?:zlib\.ts|node\/zlib-constants\.ts|node\/generated\/node-zlib\.js)$/,
  ],
  fetch: [/^packages\/runtime-js\/src\/builtins\/(?:fetch\/|fetch-keepalive\.ts$)/],
  readline: [
    /^packages\/runtime-js\/src\/builtins\/(?:readline(?:\.ts$|\/)|groups\/readline\.ts$)/,
  ],
  'web streams': [
    /^packages\/io\/src\/streams\/(?:web-streams\.ts|node\/web\.ts|node\/generated\/node-webstreams\.js)$/,
    /^packages\/runtime-js\/src\/(?:internal\/web-stream-transfer\.ts|builtins\/(?:stream-web|groups\/web-streams)\.ts)$/,
  ],
} satisfies Record<string, readonly RegExp[]>;
type Capability = keyof typeof CAPABILITIES;

/**
 * The kernel's process manager and Worker stdio: no process exists before a program runs, so they
 * come with what runs one (`@riftydev/kernel/internal/rpc` is all the start graph takes; ADR-0620).
 */
const KERNEL_PROCESS = [
  'packages/kernel/src/process-manager.ts',
  'packages/kernel/src/child-output.ts',
  'packages/kernel/src/worker-stdin-writer.ts',
];

/**
 * io the owner fetches with its program, never before ready: the owner's start graph reaches only
 * `NO_COI_START_IO` of io (ADR-0620). Node's stream stack (`streams/host.ts` builds the root stream
 * core at load), the builtin export names and absences, events, `Buffer`, primordials: nothing before
 * a program runs uses them.
 */
const PROGRAM_IO = [
  'packages/io/src/streams/host.ts',
  'packages/io/src/streams/node/bindings.ts',
  'packages/io/src/streams/node/generated/node-streams.js',
  'packages/io/src/generated/node-builtin-exports.ts',
  'packages/io/src/absent-builtins.ts',
  'packages/io/src/event-emitter.ts',
  'packages/io/src/events/generated/node-events.js',
  'packages/io/src/buffer.ts',
  'packages/io/src/primordials/generated/primordials.js',
  'packages/io/src/abort-signal-patch.ts',
];

/**
 * Capabilities the set's owner still requests. The PR that takes one out of the owner deletes it
 * here: its row reds until then, and again if it comes back. Empty = the owner holds the set.
 */
const STILL_FETCHED: ReadonlySet<Capability> = new Set<Capability>([]);

let snapshot: { snapshotId: string; archive: Buffer };
const node = JSON.parse(
  readFileSync(new URL('./fixtures/frontend-build-node-dist.json', import.meta.url), 'utf8'),
) as {
  recorded: Record<string, string>;
  inputs: Record<string, string>;
  dist: Record<string, string>;
  noCompressedSize: { dist: Record<string, string> };
  gzipThrows: { exitCode: number; stderr: string[]; dist: Record<string, string> };
};

/** One composition of the set, the project config it builds with and Node's end of that build. */
interface SetRun {
  /** The worker URL's query: which composition. */
  readonly query: string;
  /** Composed, so requested whatever `STILL_FETCHED` says. */
  readonly composed: ReadonlySet<Capability>;
  readonly config: Readonly<Record<string, string>>;
  readonly node: { exitCode: number; stderr?: string[]; dist: Record<string, string> };
  /** The snapshot as the browser hands a Brotli one on, decoded, not as gzip rifty decompresses. */
  readonly decoded?: true;
}
const SET: SetRun = {
  query: '',
  composed: new Set(['zlib']),
  config: {},
  node: { exitCode: 0, dist: node.dist },
};
const NO_ZLIB_SET = { query: '?zlib=none', composed: new Set<Capability>() };

test.beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-frontend-build-'));
  try {
    const out = join(dir, 'snapshot.tar.gz');
    const baker = fileURLToPath(new URL('./fixtures/frontend-build-snapshot.ts', import.meta.url));
    const printed = execFileSync(process.execPath, ['--import', 'tsx', baker, out], {
      encoding: 'utf8',
      timeout: 60_000,
    });
    const { snapshotId } = JSON.parse(printed.trim().split('\n').at(-1) ?? '');
    snapshot = { snapshotId, archive: readFileSync(out) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The scenario on one composition: build, stderr and `dist` against Node's, then the owner's rows. */
async function buildSet(
  { page, context, browserName }: { page: Page; context: BrowserContext; browserName: string },
  set: SetRun,
) {
  test.skip(browserName !== 'chromium', 'chromium lane: worker realms read through CDP');
  test.setTimeout(180_000);
  // Node's dist is a recorded step (`frontend-build-node-dist.mts`); its inputs are these.
  expect(node.inputs, 'inputs changed: re-run frontend-build-node-dist.mts').toEqual(inputs());
  // A pattern that names no source file cannot red its row: a move would hide its capability.
  const sourceFiles = execFileSync('git', ['ls-files', 'packages'], { encoding: 'utf8' })
    .split('\n')
    .filter((path) => /^packages\/[^/]+\/src\//.test(path) && !/\.test\.ts$|fixture/.test(path));
  for (const [capability, patterns] of Object.entries(CAPABILITIES)) {
    expect(patterns.length, `${capability}: no patterns`).toBeGreaterThan(0);
    expect(
      patterns.filter((pattern) => !sourceFiles.some((path) => pattern.test(path))),
      `${capability}: patterns naming no source file`,
    ).toEqual([]);
  }
  const wire: string[] = [];
  context.on('request', (request) => wire.push(request.url()));
  // In creation order: the page spawns the owner, the owner each child, all from the set's worker.
  const workers: Worker[] = [];
  page.on('worker', (worker) => {
    if (repoPath(worker.url()) === WORKER) workers.push(worker);
  });
  // A Brotli snapshot reaches rifty as the tar its server's `content-encoding: br` decoded to: the
  // browser decodes it, rifty reads the response (no `decompressHost`).
  await context.route('**/frontend-build-snapshot.tar.gz', (route) =>
    route.fulfill(
      set.decoded
        ? { contentType: 'application/x-tar', body: gunzipSync(snapshot.archive) }
        : { contentType: 'application/gzip', body: snapshot.archive },
    ),
  );
  await page.goto('/no-coi-harness.html');
  const sandbox = await page.evaluateHandle(
    async ({ root, worker }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      return createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: { workerUrl: `/@fs${root}/${worker}` },
      });
    },
    { root, worker: `${WORKER}${set.query}` },
  );
  const run = async () => {
    const result = await sandbox.evaluate(
      async (sandbox, { snapshotId, manifestText, sources }) => {
        const cwd = '/app';
        let stderr = '';
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stderr') stderr += event.chunk;
        });
        await sandbox.toolchain.applySnapshot({
          cwd,
          snapshot: {
            assetUrl: '/frontend-build-snapshot.tar.gz',
            snapshotId,
            templateId: 'frontend-build',
          },
        });
        // The payload's manifest is the producer's spelling; the project's is the one Node had.
        for (const [path, text] of Object.entries({ 'package.json': manifestText, ...sources }))
          await sandbox.fs.writeFile(`${cwd}/${path}`, text);
        const build = await sandbox.toolchain.runBin({
          cwd,
          binPath: `${cwd}/node_modules/.bin/vite`,
          args: ['build'],
        });
        const dist: Record<string, string> = {};
        const walk = async (dir: string, prefix: string): Promise<void> => {
          const entries = await sandbox.fs.readdir(dir);
          for (const entry of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
            if (entry.isDirectory) await walk(`${dir}/${entry.name}`, `${prefix}${entry.name}/`);
            else {
              const bytes: Uint8Array = await sandbox.fs.readFile(`${dir}/${entry.name}`);
              dist[`${prefix}${entry.name}`] = btoa(
                Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''),
              );
            }
          }
        };
        // Read whatever the exit code: Vite's reporter fails after the write.
        await walk(`${cwd}/dist`, '');
        const page = performance.getEntriesByType('resource').map((entry) => entry.name);
        return { coi: crossOriginIsolated, vfs: sandbox.vfs, build, stderr, dist, page };
      },
      { snapshotId: snapshot.snapshotId, manifestText, sources: { ...sources, ...set.config } },
    );
    // The owner's buffer after built, before dispose ends the owner.
    const ownerRealm = await workers[0]?.evaluate(() => {
      const native = Object.getOwnPropertyDescriptor(WorkerGlobalScope.prototype, 'performance');
      const timeline = native?.get?.call(self) as Performance;
      const entries = timeline.getEntriesByType('resource');
      return {
        name: self.name,
        requested: entries.map((entry) => entry.name),
        startTimes: entries.map((entry) => entry.startTime),
        // The worker's mark once the owner's static graph has loaded, before it starts.
        staticGraphAt: timeline.getEntriesByName('rifty-set-owner-static-graph', 'mark')[0]
          ?.startTime,
      };
    });
    // Rifty's own I/O in the owner realm once built, beside the program's globals: each VFS's
    // `openReadable` read to the end, in `chunkSize` chunks (rifty's own reader of the VFS API; a
    // guest's `fs.createReadStream` is Node's over `fs.read`). The realm's own module instances
    // (its async VFS is set).
    const readable = await workers[0]?.evaluate(async (root) => {
      const load = (path: string) => import(`/@fs${root}/${path}`);
      const { asyncVfs, createMemoryFs } = await load('packages/vfs/src/internal/index.ts');
      const { SyncMirrorVfs } = await load('packages/workbench/src/glue/sync-mirror-vfs.ts');
      const { OpfsVfs } = await load('packages/vfs/src/opfs.ts');
      const bytes = Uint8Array.from({ length: 200_000 }, (_, i) => i % 251);
      type Readable = {
        writeFile(path: string, bytes: Uint8Array): Promise<void>;
        openReadable(path: string, opts: object): Promise<ReadableStream<Uint8Array>>;
      };
      const readToEnd = async (vfs: Readable, path: string) => {
        try {
          await vfs.writeFile(path, bytes);
          const reader = (await vfs.openReadable(path, { chunkSize: 65_536 })).getReader();
          let read = 0;
          let same = true;
          const chunks: number[] = [];
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            same &&= value.every((byte, i) => byte === bytes[read + i]);
            read += value.byteLength;
            chunks.push(value.byteLength);
          }
          return `${read} ${same} ${chunks.join(',')}`;
        } catch (error) {
          return `${(error as Error).name} ${(error as Error).message}`;
        }
      };
      return {
        instance: asyncVfs() !== null,
        memory: await readToEnd(createMemoryFs().vfs, '/readable.bin'),
        syncMirror: await readToEnd(new SyncMirrorVfs(), '/app/readable.bin'),
        opfs: await readToEnd(new OpfsVfs(), '/rifty-set-readable.bin'),
      };
    }, root);
    return { result, ownerRealm, readable };
  };
  const { result, ownerRealm, readable } = await run().finally(() =>
    sandbox.evaluate((sandbox) => sandbox.dispose()),
  );
  expect(result.coi).toBe(false);
  expect(result.vfs).toMatchObject({ backend: 'memory' });
  expect(result.build, result.stderr).toMatchObject({ exitCode: set.node.exitCode });
  if (set.node.stderr) expect(stderrHead(result.stderr)).toEqual(set.node.stderr);
  expect(result.dist).toEqual(set.node.dist);
  expect(wire.filter((url) => /npm-registry|registry\.npmjs/.test(url))).toEqual([]);
  expect(readable).toEqual({
    instance: true,
    memory: '200000 true 65536,65536,65536,3392',
    syncMirror: '200000 true 65536,65536,65536,3392',
    opfs: '200000 true 65536,65536,65536,3392',
  });

  expect(ownerRealm?.name).toMatch(/^(?!rifty-no-coi-node-child\/v1$)/);
  const owner = (ownerRealm?.requested ?? []).map(repoPath);
  const pagePaths = result.page.map(repoPath);
  const wirePaths = wire.map(repoPath);
  // Not empty, and recorded until built: its own op modules, the snapshot, the program and child
  // modules of its composition, the child it spawned.
  expect(owner).toEqual(
    expect.arrayContaining([
      'packages/workbench/src/workers/no-coi-owner-core.ts',
      'packages/workbench/src/workers/no-coi-snapshot-application.ts',
      'packages/workbench/src/workers/no-coi-program-core.ts',
      PROGRAM_MODULE,
      CHILD_MODULE,
      'apps/playground/frontend-build-snapshot.tar.gz',
      WORKER,
    ]),
  );
  // The set's composition, not the stock one: the stock owner, program and child modules never asked.
  expect(owner).not.toContain('packages/workbench/src/workers/no-coi-toolchain-owner.ts');
  expect(owner).not.toContain('packages/workbench/src/workers/no-coi-owner-program.ts');
  expect(owner).not.toContain('packages/workbench/src/workers/no-coi-child-entry.ts');
  // Realms apart: a child ran (spawned from the set's worker); the page's SDK entry is in the
  // page's buffer only, the child module in the owner's, not the page's.
  expect(workers.length).toBeGreaterThan(1);
  expect(wirePaths).toContain(CHILD_MODULE);
  expect(pagePaths).not.toContain(CHILD_MODULE);
  expect(pagePaths).toContain('packages/rifty/src/index.ts');
  expect(owner).not.toContain('packages/rifty/src/index.ts');

  const byCapability = Object.fromEntries(
    Object.entries(CAPABILITIES).map(([capability, patterns]) => [
      capability,
      owner.filter((path) => patterns.some((pattern) => pattern.test(path))),
    ]),
  ) as Record<Capability, string[]>;
  await test.info().attach('owner-requests.json', {
    body: JSON.stringify({ byCapability, owner }, null, 1),
    contentType: 'application/json',
  });
  // The owner's start graph: what it requested before the worker's mark, set once the core's static
  // graph has loaded and before the owner starts, so before any `import()` of its composition
  // (program and child modules, the zlib group). zlib's JS is never in it, composed or not: it comes
  // with the zlib group (ADR-0616).
  const startTimes = ownerRealm?.startTimes ?? [];
  const staticGraphAt = ownerRealm?.staticGraphAt ?? Number.NaN;
  expect(staticGraphAt, 'the worker marked its static graph').toBeGreaterThan(0);
  const startGraph = owner.filter(
    (_, index) => (startTimes[index] ?? staticGraphAt) < staticGraphAt,
  );
  expect(startGraph).toContain('packages/workbench/src/workers/no-coi-owner-core.ts');
  expect(
    startGraph.filter((path) => CAPABILITIES.zlib.some((pattern) => pattern.test(path))),
    "zlib's JS in the owner's start graph",
  ).toEqual([]);
  expect(
    startGraph.filter((path) => KERNEL_PROCESS.includes(path)),
    "the kernel's process manager or Worker stdio in the owner's start graph",
  ).toEqual([]);
  expect(owner, 'the owner requested them with its program').toEqual(
    expect.arrayContaining(KERNEL_PROCESS),
  );
  expect(
    startGraph.filter((path) => path.startsWith('packages/io/') && !NO_COI_START_IO.includes(path)),
    "io past NO_COI_START_IO in the owner's start graph",
  ).toEqual([]);
  expect(owner, 'the owner requested them with its program').toEqual(
    expect.arrayContaining(PROGRAM_IO),
  );
  for (const capability of Object.keys(CAPABILITIES) as Capability[]) {
    await test.step(capability, () => {
      const files = byCapability[capability];
      const composed = set.composed.has(capability);
      const fetched = composed || STILL_FETCHED.has(capability);
      expect
        .soft(
          files.length > 0,
          fetched
            ? composed
              ? `${capability} is composed, yet the owner requested none of it`
              : `${capability} left the owner: delete it from STILL_FETCHED`
            : `${capability} is back in the owner: ${files.join(', ')}`,
        )
        .toBe(fetched);
    });
  }
  return result;
}

test('the frontend-build set builds a Vite project from its snapshot as Node does; its owner requests no left-out capability', async ({
  page,
  context,
  browserName,
}) => {
  await buildSet({ page, context, browserName }, SET);
});

test('the frontend-build set applies a snapshot the browser decoded (a Brotli one) and builds as Node does', async ({
  page,
  context,
  browserName,
}) => {
  await buildSet({ page, context, browserName }, { ...SET, decoded: true });
});

test('the frontend-build set without zlib builds a project that sets build.reportCompressedSize: false as Node does; its owner requests no zlib', async ({
  page,
  context,
  browserName,
}) => {
  await buildSet(
    { page, context, browserName },
    {
      ...NO_ZLIB_SET,
      config: noCompressedSizeConfig,
      node: { exitCode: 0, dist: node.noCompressedSize.dist },
    },
  );
});

test("the frontend-build set without zlib, Vite's default config: the build fails at zlib.gzip naming the capability, after writing dist, as Node's would", async ({
  page,
  context,
  browserName,
}) => {
  const result = await buildSet(
    { page, context, browserName },
    { ...NO_ZLIB_SET, config: {}, node: node.gzipThrows },
  );
  // Rifty's part, exact: Vite's reporter prints the absence error of the gzip call.
  expect(stderrHead(result.stderr)).toEqual([
    '✗ Build failed in <time>',
    'error during build:',
    "[vite:reporter] Not implemented: zlib.gzip (node:zlib is not in this sandbox: add the 'zlib' capability)",
  ]);
});
