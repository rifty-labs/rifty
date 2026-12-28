import { rollupFiles } from '../browser-unit/fixtures/npm-express/twins.ts';
import { type Page, expect, test } from './fixtures/test.ts';

/**
 * The page's `capabilityReport` follows the composition the owner states in its ready message
 * (map item 7, user 2026-12-28; ADR-0622): a Node-feature row whose capability is absent turns
 * `throwing`, an absent capability with no row gets one, each naming the capability as the call's
 * own error does. For each such row the same test makes the call it speaks of. Stock lists every
 * capability: its report is base's, value for value. A ready message of another protocol version
 * (a Worker file older than the page) is refused, as every frame of another version.
 */
const root = process.cwd().replaceAll('\\', '/');
const fixture = (name: string) => `/@fs${root}/tests/no-coi/fixtures/${name}`;
const STOCK_WORKER = `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`;

interface Row {
  readonly feature: string;
  readonly status: string;
  readonly error?: {
    readonly name: string;
    readonly feature?: string;
    readonly capability?: string;
  };
}
interface Called {
  readonly name: string;
  readonly feature?: string;
  readonly message: string;
}

/** Stock's report on this harness (base 7d0c64ece7): the page controlled, default `host` vm. */
const STOCK: readonly Row[] = [
  { feature: 'fs', status: 'working' },
  { feature: 'npm.install', status: 'working' },
  { feature: 'node_modules.bin', status: 'working' },
  { feature: 'child_process.spawn.stdio', status: 'working' },
  { feature: 'child_process.spawn', status: 'working' },
  {
    feature: 'worker_threads.Worker',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
  },
  {
    feature: 'os.parallelism',
    status: 'degraded',
    warning: 'reports one CPU; host parallelism is not exposed',
    value: 1,
  } as Row,
  {
    feature: 'child_process.execSync',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'child_process.execSync' },
  },
  {
    feature: 'toolchain.threaded-wasm',
    status: 'throwing',
    error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
  },
  { feature: 'toolchain.dev-hmr', status: 'working' },
  {
    feature: 'node:vm',
    status: 'degraded',
    warning:
      "host engine: contexts share the host's built-in classes, so instanceof is true across contexts and a patched prototype is seen by all; select vmEngine: 'quickjs' for a real realm",
  } as Row,
];

const throwing = (feature: string, errorFeature: string, capability: string): Row => ({
  feature,
  status: 'throwing',
  error: { name: 'NotImplementedError', feature: errorFeature, capability },
});
const NPM = throwing('npm.install', 'sandbox.toolchain.install', 'npm-install');
const HMR = throwing('toolchain.dev-hmr', 'sandbox.toolchain.startBin', 'net');
const NET = throwing('node:net', 'net', 'net');
const VM = throwing('node:vm', 'vm', 'vm');
const FETCH = throwing('fetch', 'fetch', 'fetch');
const READLINE = throwing('node:readline', 'readline', 'readline');
const STREAMS = throwing('node:stream/web', 'stream/web', 'web-streams');
const WASI = throwing('node:wasi', 'wasi', 'wasi');
const ZLIB = throwing('node:zlib', 'zlib', 'zlib');
const SH = throwing('sh', 'sh', 'shell');
const PROJECT = throwing('project.run', 'sandbox.project.run', 'shell');
// `execSync` takes sh's command line.
const EXEC_SYNC = throwing('child_process.execSync', 'sh', 'shell');
// The shell composes git and git the shell (ADR-0622): without git, `git` is one of sh's commands, refused naming 'shell'.
const GIT = throwing('git', 'child_process.spawn.shell-command', 'shell');
const TWINS = throwing('npm.native-twins', 'twin-catalogue', 'native-twins');
// Without child processes every way to a child is their absence's, `sh` and git too.
const ALONE = [
  throwing('node:worker_threads', 'worker_threads', 'worker-threads'),
  PROJECT,
  ...['child_process.spawn.stdio', 'child_process.spawn', 'sh', 'git'].map((feature) =>
    throwing(feature, 'child_process.spawn', 'child-process'),
  ),
  throwing('child_process.execSync', 'child_process.execSync', 'child-process'),
  ...['worker_threads.Worker', 'toolchain.threaded-wasm'].map((feature) =>
    throwing(feature, 'worker_threads.Worker', 'worker-threads'),
  ),
];
const OPFS: Row = {
  feature: 'storage.opfs',
  status: 'throwing',
  error: { name: 'StorageCapabilityError', capability: 'opfs' },
};

/** Stock's rows, those named replaced in place, the rest after them in the order given. */
function report(...rows: readonly Row[]): readonly Row[] {
  const replaced = STOCK.map((row) => rows.find(({ feature }) => feature === row.feature) ?? row);
  return [
    ...replaced,
    ...rows.filter((row) => !STOCK.some(({ feature }) => feature === row.feature)),
  ];
}

/** A program's ways in, by row: each run only where its row is `throwing` with a capability. */
const PROGRAM = `
const fs = require('node:fs');
const cp = require('node:child_process');
const spawn = () => cp.spawn(process.execPath, ['-e', '']);
const thread = () => new (require('node:worker_threads').Worker)('', { eval: true });
const ways = {
  'child_process.spawn': spawn,
  'child_process.spawn.stdio': spawn,
  'child_process.execSync': () => cp.execSync('true'),
  'worker_threads.Worker': thread,
  'toolchain.threaded-wasm': thread,
  'node:worker_threads': () => new (require('node:worker_threads').MessageChannel)(),
  'node:net': () => require('node:net').createServer(),
  'node:vm': () => require('node:vm').runInNewContext('1'),
  'node:wasi': () => new (require('node:wasi').WASI)({ version: 'preview1' }),
  'node:zlib': () => require('node:zlib').gzipSync('x'),
  'node:readline': () => require('node:readline').createInterface({ input: process.stdin }),
  'node:stream/web': () => new (require('node:stream/web').ReadableStream)(),
  fetch: () => fetch('http://127.0.0.1:1/'),
  sh: () => cp.spawn('sh', ['-c', 'true']),
  git: () => cp.spawn('git', ['status']),
};
(async () => {
  const out = {};
  for (const feature of JSON.parse(fs.readFileSync('/app/calls.json', 'utf8'))) {
    try {
      await ways[feature]();
      out[feature] = 'ran';
    } catch (error) {
      out[feature] = { name: error.name, feature: error.feature, message: error.message };
    }
  }
  fs.writeFileSync('/app/called.json', JSON.stringify(out));
})();
`;

/** Opens the fixture, reads the report, makes the call of each row an absence made `throwing`. */
async function readAndCall(page: Page, workerUrl: string) {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, workerUrl, program, tree }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const options = {
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: { workerUrl },
      };
      const failure = (error: Error & { feature?: string }) => ({
        name: error.name,
        feature: error.feature,
        message: error.message,
      });
      const sandbox = await createSandbox({ ...options, storage: { persistence: 'ephemeral' } });
      const features = sandbox.capabilityReport.features as {
        feature: string;
        status: string;
        error?: { capability?: string };
      }[];
      const called: Record<string, unknown> = {};
      try {
        const named = features
          .filter((row) => row.status === 'throwing' && row.error?.capability !== undefined)
          .map((row) => row.feature);
        const cwd = '/app';
        await sandbox.fs.writeFile(`${cwd}/probe.cjs`, program);
        await sandbox.fs.writeFile(
          `${cwd}/node_modules/.bin/probe`,
          "import('../../probe.cjs');\n",
        );
        for (const [path, text] of Object.entries(tree as Record<string, string>))
          await sandbox.fs.writeFile(`${cwd}/${path}`, text);
        await sandbox.fs.writeFile(
          `${cwd}/node_modules/.bin/native`,
          "#!/usr/bin/env node\nimport('../rollup/dist/native.js');\n",
        );
        const inProgram = [
          'child_process.spawn',
          'child_process.spawn.stdio',
          'child_process.execSync',
          'worker_threads.Worker',
          'toolchain.threaded-wasm',
          'node:worker_threads',
          'node:net',
          'node:vm',
          'node:wasi',
          'node:zlib',
          'node:readline',
          'node:stream/web',
          'fetch',
          'sh',
          'git',
        ].filter((feature) => named.includes(feature));
        await sandbox.fs.writeFile(`${cwd}/calls.json`, JSON.stringify(inProgram));
        if (inProgram.length > 0) {
          await sandbox.toolchain.runBin({
            cwd,
            binPath: `${cwd}/node_modules/.bin/probe`,
            args: [],
          });
          Object.assign(
            called,
            JSON.parse(await sandbox.fs.readFile(`${cwd}/called.json`, 'utf8')),
          );
        }
        if (named.includes('npm.install'))
          called['npm.install'] = await sandbox.toolchain
            .install({ cwd, registryUrl: 'http://127.0.0.1:1/npm-registry' })
            .then(() => 'ran', failure);
        if (named.includes('project.run'))
          called['project.run'] = await sandbox
            .project({ root: cwd })
            .run('true')
            // A command's outcome carries the error's name and text, which holds the feature.
            .completion.then(({ error }: { error?: Error }) =>
              error
                ? { ...failure(error), feature: /^Not implemented: (\S+)/.exec(error.message)?.[1] }
                : 'ran',
            );
        if (named.includes('toolchain.dev-hmr'))
          called['toolchain.dev-hmr'] = await sandbox.toolchain
            .startBin({ cwd, binPath: `${cwd}/node_modules/.bin/probe`, args: [], port: 5199 })
            .then(() => 'ran', failure);
        if (named.includes('npm.native-twins'))
          called['npm.native-twins'] = await sandbox.toolchain
            .runBin({ cwd, binPath: `${cwd}/node_modules/.bin/native`, args: [] })
            .then(() => 'ran', failure);
      } finally {
        sandbox.dispose();
      }
      if (features.some((row) => row.feature === 'storage.opfs' && row.status === 'throwing'))
        called['storage.opfs'] = await createSandbox({
          ...options,
          storage: { persistence: 'required' },
        }).then((other: { dispose(): void }) => {
          other.dispose();
          return 'ran';
        }, failure);
      return { coi: crossOriginIsolated, features, called };
    },
    { root, workerUrl, program: PROGRAM, tree: rollupFiles() },
  );
}

/** The report and the call agree: the call's error is the row's, naming the row's capability. */
function expectCallsAgree(features: readonly Row[], called: Record<string, unknown>) {
  const named = features.filter((row) => row.status === 'throwing' && row.error?.capability);
  expect(Object.keys(called).sort()).toEqual(named.map((row) => row.feature).sort());
  for (const row of named) {
    const error = called[row.feature] as Called;
    const at = `${row.feature}: ${JSON.stringify(error)}`;
    expect.soft(error, at).toMatchObject({ name: row.error?.name });
    if (row.error?.feature !== undefined)
      expect
        .soft(
          error.feature === row.error.feature || error.feature?.startsWith(`${row.error.feature}.`),
          at,
        )
        .toBe(true);
    expect.soft(error.message, at).toContain(`add the '${row.error?.capability}' capability`);
  }
}

for (const [name, workerUrl, expected] of [
  [
    'the frontend-build set (base, child processes, threads, zlib)',
    fixture('no-coi-frontend-build-worker.ts'),
    report(
      NPM,
      HMR,
      NET,
      VM,
      FETCH,
      READLINE,
      STREAMS,
      WASI,
      EXEC_SYNC,
      PROJECT,
      SH,
      GIT,
      TWINS,
      OPFS,
    ),
  ],
  ['stock without net', fixture('no-coi-without-net-worker.ts'), report(HMR, NET)],
  ['stock without zlib', fixture('no-coi-without-zlib-worker.ts'), report(ZLIB)],
  [
    'the base composition (no installer, shell, git, twins, OPFS)',
    fixture('no-coi-base-composition-worker.ts'),
    report(NPM, EXEC_SYNC, PROJECT, SH, GIT, TWINS, OPFS),
  ],
  [
    'the base composition without child processes and threads',
    `${fixture('no-coi-base-composition-worker.ts')}?alone`,
    report(NPM, ...ALONE, TWINS, OPFS),
  ],
] as const)
  test(`${name}: each absent capability's row throws naming it, as its call does`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'chromium lane: as the set rows');
    test.setTimeout(120_000);
    const result = await readAndCall(page, workerUrl);
    expect(result.coi).toBe(false);
    expect(result.features).toEqual(expected);
    expectCallsAgree(result.features, result.called);
  });

test('stock lists every capability: its report is base’s, value for value', async ({ page }) => {
  test.setTimeout(60_000);
  const result = await readAndCall(page, STOCK_WORKER);
  expect(result.features).toEqual(STOCK);
  expect(result.called).toEqual({});
});

/**
 * Contract 4 (no silent default): the toolchain protocol names its frames' shape; a peer of another
 * version is refused at the handshake, before anything runs (ADR-0377 §5). The ready frame of a
 * Worker file older than this page (base's: no list) and one of a later version, each from a real
 * Worker, are refused alike: `createSandbox` rejects, the Worker terminated.
 */
for (const [name, frame] of [
  [
    'an older Worker file (base’s frame, no list)',
    { type: 'toolchain-ready', protocol: 'rifty.sandbox-toolchain/v9', vfsBackend: 'memory' },
  ],
  [
    'a later Worker file',
    {
      type: 'toolchain-ready',
      protocol: 'rifty.sandbox-toolchain/v11',
      vfsBackend: 'memory',
      capabilities: ['child-process'],
    },
  ],
] as const)
  test(`a ready message from ${name} is refused, never read as every capability`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/no-coi-harness.html');
    const outcome = await page.evaluate(
      async ({ root, frame }) => {
        const source = `postMessage({ type: 'ready' }); postMessage(${JSON.stringify(frame)});`;
        const workerUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        try {
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            toolchain: { workerUrl },
          });
          const features = sandbox.capabilityReport.features;
          sandbox.dispose();
          return { status: 'opened', features };
        } catch (error) {
          const { name, feature, message } = error as Error & { feature?: string };
          return { status: 'rejected', name, feature, message };
        } finally {
          URL.revokeObjectURL(workerUrl);
        }
      },
      { root, frame },
    );
    expect(outcome).toEqual({
      status: 'rejected',
      name: 'NotImplementedError',
      feature: 'sandbox.toolchain.worker',
      message:
        'Not implemented: sandbox.toolchain.worker (toolchain Worker sent an invalid readiness frame)',
    });
  });
