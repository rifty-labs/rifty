import type { ToolchainSandbox } from '../../packages/rifty/src/index.ts';
import {
  type ProcessLifecycleCase,
  runLifecycleOracle,
} from '../browser-unit/fixtures/process-lifecycle-cases.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// `toolchain.startBin` of a bin that ends before it listens: the call rejects as soon as the
// process ends, with Node's exit status and what the bin printed (ADR-0377 correction
// 2026-12-23). Oracle: the same program in live Node.

const ROOT = '/resident-start';
const PORT = 5196;

// A start that never settles is the bug this file guards.
test.setTimeout(60_000);

interface StartOutcome {
  readonly started?: string;
  readonly error?: {
    readonly name: string;
    readonly message: string;
    readonly feature?: string;
    readonly exitCode?: number;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly cause?: { readonly name: string; readonly message: string };
  };
  /** After `restart`: the files the bin left. */
  readonly left?: string;
}

async function startBin(
  page: Page,
  input: {
    readonly files: Readonly<Record<string, string>>;
    readonly bin: string;
    readonly args?: readonly string[];
    readonly startupTimeoutMs?: number;
    readonly install?: boolean;
    readonly evalBefore?: string;
    /** Runs while the start is asked for, not awaited: its output is not the bin's. */
    readonly evalBeside?: string;
    /** Written to stdin once the bin prints `ready for input`. */
    readonly stdin?: string;
    readonly readAfterRestart?: string;
  },
): Promise<StartOutcome> {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ workspace, root, port, input }) => {
      const { createSandbox } = await import(`/@fs${workspace}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${workspace}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as ToolchainSandbox;
      try {
        for (const [path, content] of Object.entries(input.files))
          await sandbox.fs.writeFile(`${root}/${path}`, content);
        if (input.install)
          await sandbox.toolchain.install({ cwd: root, registryUrl: '/npm-registry' });
        if (input.evalBefore) await sandbox.runtime.eval(input.evalBefore);
        if (input.stdin !== undefined)
          sandbox.runtime.on((event) => {
            if (event.type !== 'stdout' || !event.chunk.includes('ready for input')) return;
            setTimeout(() => sandbox.runtime.writeStdin(input.stdin as string), 200);
          });
        if (input.evalBeside) void sandbox.runtime.eval(input.evalBeside);
        const outcome: StartOutcome = await sandbox.toolchain
          .startBin({
            cwd: root,
            binPath: `${root}/node_modules/.bin/${input.bin}`,
            args: input.args ?? [],
            port,
            ...(input.startupTimeoutMs && { startupTimeoutMs: input.startupTimeoutMs }),
          })
          .then(
            async ({ previewUrl }) => ({ started: await (await fetch(previewUrl)).text() }),
            (error) => ({
              error: {
                name: error.name,
                message: error.message,
                feature: error.feature,
                exitCode: error.exitCode,
                stdout: error.stdout,
                stderr: error.stderr,
                cause: error.cause && { name: error.cause.name, message: error.cause.message },
              },
            }),
          );
        if (input.readAfterRestart === undefined) return outcome;
        await sandbox.restart({ preview: { src: '' } });
        const left = await sandbox.fs.readFile(`${root}/${input.readAfterRestart}`, 'utf8');
        return { ...outcome, left };
      } finally {
        sandbox.dispose();
      }
    },
    {
      workspace: process.cwd().replaceAll('\\', '/'),
      root: ROOT,
      port: PORT,
      input,
    },
  );
}

/** `node_modules/.bin/dev` launching the program, as npm's linker writes it. */
const asBin = (file: string, source: string) => ({
  files: {
    [`node_modules/dev/${file}`]: source,
    'node_modules/dev/package.json': '{"name":"dev"}',
    'node_modules/.bin/dev': `#!/usr/bin/env node\nimport('../dev/${file}');\n`,
  },
  bin: 'dev',
});

interface Row {
  readonly name: string;
  readonly file: string;
  readonly source: string;
  /** In Node's stderr and in rifty's; absent: both print nothing there. */
  readonly stderr?: string;
}

const rows: readonly Row[] = [
  {
    name: 'exit with a code while it loads',
    file: 'cli.cjs',
    source: "console.log('starting'); console.error('bad flag'); process.exit(3);",
    stderr: 'bad flag',
  },
  {
    name: 'exit from a later task',
    file: 'cli.cjs',
    source:
      "process.stdout.write('one\\n'); setTimeout(() => { process.stderr.write('no config\\n'); process.exit(4); }, 5);",
    stderr: 'no config',
  },
  {
    name: 'error caught, printed, exit in a promise (Vite)',
    file: 'cli.mjs',
    source:
      "async function main() { await null; throw new Error('config broke'); }\nmain().catch((e) => { console.error(e.message); process.exit(1); });",
    stderr: 'config broke',
  },
  {
    name: 'exit while the entry still awaits',
    file: 'cli.mjs',
    source: 'setTimeout(() => process.exit(5), 5);\nawait new Promise(() => {});',
  },
  {
    name: 'throw while it loads (CommonJS)',
    file: 'cli.cjs',
    source: "console.log('starting'); throw new Error('sync boom');",
    stderr: 'Error: sync boom',
  },
  {
    name: 'throw while it loads (ES module)',
    file: 'cli.mjs',
    source: "await null; throw new Error('esm boom');",
    stderr: 'Error: esm boom',
  },
  {
    name: 'throw in a timer',
    file: 'cli.cjs',
    source: "setTimeout(() => { throw new Error('late boom'); }, 5);",
    stderr: 'Error: late boom',
  },
  {
    name: "an async 'exit' listener's last line and status",
    file: 'cli.cjs',
    source:
      "process.on('exit', async () => { console.log('closing'); await null; console.log('closed'); process.exitCode = 6; });",
  },
  {
    name: 'unhandled rejection',
    file: 'cli.cjs',
    source: "Promise.reject(new Error('rejected boom')); setInterval(() => {}, 1000);",
    stderr: 'Error: rejected boom',
  },
  {
    name: 'missing dependency',
    file: 'cli.cjs',
    source: "require('nope-missing');",
    stderr: "Cannot find module 'nope-missing'",
  },
  {
    name: 'end without listening',
    file: 'cli.cjs',
    source: "setTimeout(() => console.log('nothing to serve'), 5);",
  },
  {
    name: "end without listening, exitCode set in 'exit'",
    file: 'cli.cjs',
    source: "process.on('exit', () => { console.log('bye'); process.exitCode = 6; });",
  },
  {
    name: "throw in an 'exit' listener, exitCode set",
    file: 'cli.cjs',
    source: "process.exitCode = 8; process.on('exit', () => { throw new Error('exit boom'); });",
    stderr: 'Error: exit boom',
  },
  {
    name: 'a throw while exit(3) unwinds',
    file: 'cli.cjs',
    source: "try { process.exit(3); } finally { throw new Error('too late'); }",
  },
  {
    name: 'exit(2) in a promise whose catch prints and exits 1',
    file: 'cli.cjs',
    source:
      "async function main() { await null; process.exit(2); }\nmain().catch((e) => { console.error('fatal', e.message); process.stdout.write('late'); process.exit(1); });",
  },
  {
    name: 'a throw while exit(4) unwinds in a timer',
    file: 'cli.cjs',
    source:
      "setTimeout(() => { try { process.exit(4); } finally { console.error('lost'); throw new Error('noise'); } }, 5);",
  },
  {
    name: 'console.log between the bytes of a character',
    file: 'cli.cjs',
    source:
      "process.stdout.write(Buffer.from([226])); console.log('hello'); process.stdout.write(Buffer.from([130, 172]));",
  },
  {
    name: "throw after the bin replaced 'process.stderr.write'",
    file: 'cli.cjs',
    source:
      "process.stderr.write = () => true; setTimeout(() => { throw new Error('silent boom'); }, 5);",
    stderr: 'Error: silent boom',
  },
  {
    name: 'top-level await that never settles',
    file: 'cli.mjs',
    source: "console.log('waiting'); await new Promise(() => {});",
    stderr: 'Warning: Detected unsettled top-level await at',
  },
  {
    name: "top-level await on an unref'd timer",
    file: 'cli.mjs',
    source: "await new Promise((r) => setTimeout(r, 2000).unref()); console.log('after');",
    stderr: 'Warning: Detected unsettled top-level await at',
  },
  {
    name: 'output that is not whole UTF-8',
    file: 'cli.cjs',
    source:
      'process.stdout.write(Buffer.from([239, 187, 191, 65, 0, 255, 226])); process.exitCode = 1;',
  },
];

for (const row of rows) {
  test(`startBin rejects when the bin ends before it listens: ${row.name}`, async ({ page }) => {
    const program: ProcessLifecycleCase = {
      name: row.name,
      files: { [row.file]: row.source },
      nodeArgv: [row.file],
    };
    const node = await runLifecycleOracle(program);
    const outcome = await startBin(page, asBin(row.file, row.source));
    expect(outcome.error, JSON.stringify({ node, outcome }, null, 2)).toMatchObject({
      name: 'SandboxResidentExitError',
      exitCode: node.code,
      stdout: node.stdout,
      message: expect.stringContaining(
        `resident bin exited with code ${node.code} before it listened on port ${PORT}`,
      ),
    });
    if (row.stderr === undefined) {
      expect({ node: node.stderr, rifty: outcome.error?.stderr }).toEqual({ node: '', rifty: '' });
      return;
    }
    expect(node.stderr).toContain(row.stderr);
    expect(outcome.error?.stderr).toContain(row.stderr);
    expect(outcome.error?.message).toContain(row.stderr);
  });
}

test('startBin of real Vite rejects when its config does not load, with what Vite printed', async ({
  page,
}) => {
  const outcome = await startBin(page, {
    install: true,
    bin: 'vite',
    args: ['--port', String(PORT), '--strictPort'],
    files: {
      'package.json': JSON.stringify({
        name: 'no-coi-dev-hmr',
        private: true,
        type: 'module',
        devDependencies: { vite: '7.3.6' },
      }),
      ...registryLockFile('package-lock.json', 'nocoi-vite-7.3.6-dev'),
      'vite.config.js': "import x from 'nope-missing';\nexport default { plugins: [x] };\n",
      'index.html': 'hi',
    },
  });
  expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
    name: 'SandboxResidentExitError',
    exitCode: 1,
    stderr: expect.stringMatching(
      /failed to load config from \/resident-start\/vite\.config\.js[\s\S]*nope-missing/u,
    ),
  });
});

for (const [feature, source] of [
  ['cluster.fork', "require('node:cluster').fork();"],
  ['process.kill.group', "process.kill(0, 'SIGTERM');"],
] as const) {
  test(`startBin names a rifty gap that ended the bin: ${feature}`, async ({ page }) => {
    const outcome = await startBin(page, asBin('cli.cjs', source));
    expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
      name: 'NotImplementedError',
      feature,
    });
  });
}

test('startBin rejects with 128+n when the bin ends itself by a signal', async ({ page }) => {
  const outcome = await startBin(
    page,
    asBin('cli.cjs', "console.log('bye'); process.kill(process.pid, 'SIGTERM');"),
  );
  expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
    name: 'SandboxResidentExitError',
    exitCode: 143,
    stdout: 'bye\n',
    stderr: '',
  });
});

test('the error carries the output of the bin alone', async ({ page }) => {
  const outcome = await startBin(page, {
    ...asBin('cli.cjs', "console.log('first'); setTimeout(() => process.exit(6), 100);"),
    evalBeside: "console.error('foreign'); console.log('unrelated');",
  });
  expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
    message: `resident bin exited with code 6 before it listened on port ${PORT}`,
    stdout: 'first\n',
    stderr: '',
  });
});

test('startBin of a bin that lives on without the port rejects at the limit, naming what it listens on', async ({
  page,
}) => {
  const outcome = await startBin(page, {
    ...asBin(
      'cli.cjs',
      "require('node:http').createServer(() => {}).listen(5197, () => console.log('on 5197'));",
    ),
    startupTimeoutMs: 5_000,
  });
  expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
    message: `resident bin did not listen on port ${PORT} within 5000ms (it listens on 5197); startBin's startupTimeoutMs gives it longer`,
    stdout: 'on 5197\n',
  });
});

test('a file the bin wrote before it exited is there after restart', async ({ page }) => {
  const outcome = await startBin(page, {
    ...asBin('cli.cjs', "require('node:fs').writeFileSync('debug.log', 'why'); process.exit(1);"),
    readAfterRestart: 'debug.log',
  });
  expect(outcome).toMatchObject({ error: { exitCode: 1 }, left: 'why' });
});

for (const { name, source } of [
  {
    name: 'a child process',
    source:
      "require('node:child_process').execFile('node', ['-e', \"setTimeout(() => console.log('ready'), 300)\"], (e, out) => require('node:http').createServer((q, r) => r.end(e ? String(e) : out)).listen(PORT));",
  },
  {
    name: 'a file read',
    source:
      "require('node:fs').readFile(__filename, () => require('node:http').createServer((q, r) => r.end('ready\\n')).listen(PORT));",
  },
  {
    name: 'a dynamic import, a promise file read, a timer',
    source:
      "(async () => { await import('node:url'); await require('node:fs/promises').readFile(__filename); await new Promise((r) => setTimeout(r, 200)); require('node:http').createServer((q, r) => r.end('ready\\n')).listen(PORT); })();",
  },
  {
    name: 'WebAssembly and a MessageChannel',
    source:
      "(async () => { await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0])); const { port1, port2 } = new MessageChannel(); await new Promise((r) => { port1.onmessage = r; port2.postMessage(1); }); require('node:http').createServer((q, r) => r.end('ready\\n')).listen(PORT, () => port1.close()); })();",
  },
  {
    name: 'a message an unref’d timer sends',
    source:
      "const { port1, port2 } = new MessageChannel(); port1.onmessage = () => require('node:http').createServer((q, r) => r.end('ready\\n')).listen(PORT, () => port1.close()); setTimeout(() => port2.postMessage(1), 300).unref();",
  },
]) {
  test(`startBin still waits for a bin that listens after ${name}`, async ({ page }) => {
    const outcome = await startBin(page, asBin('cli.cjs', source.replace('PORT', String(PORT))));
    expect(outcome.started, JSON.stringify(outcome)).toBe('ready\n');
  });
}

test("an earlier eval's failure does not end the bin", async ({ page }) => {
  const outcome = await startBin(page, {
    ...asBin(
      'cli.cjs',
      `setTimeout(() => require('node:http').createServer((q, r) => r.end('ready')).listen(${PORT}), 100);`,
    ),
    evalBefore: "Promise.reject(new Error('earlier'));",
  });
  expect(outcome.started, JSON.stringify(outcome)).toBe('ready');
});

for (const [name, source] of [
  [
    'readline',
    "const rl = require('node:readline').createInterface({ input: process.stdin }); rl.once('line', (line) => { rl.close(); serve(line); });",
  ],
  [
    'fs.read',
    "require('node:fs').read(0, Buffer.alloc(3), 0, 3, null, (e, n, b) => serve(e ? String(e) : b.toString()));",
  ],
] as const) {
  test(`startBin still waits for a bin that asks on stdin before it listens: ${name}`, async ({
    page,
  }) => {
    const outcome = await startBin(page, {
      ...asBin(
        'cli.cjs',
        `const serve = (text) => require('node:http').createServer((q, r) => r.end(text)).listen(${PORT});
${source}
console.log('ready for input');`,
      ),
      stdin: 'yes\n',
    });
    expect(outcome.started, JSON.stringify(outcome)).toBe('yes');
  });
}

test('a process of the bin that listens after the bin ended is not its server', async ({
  page,
}) => {
  const outcome = await startBin(page, {
    ...asBin(
      'cli.cjs',
      `if (process.argv[2] === 'child') {
  process.send('up');
  setTimeout(() => require('node:http').createServer((_, res) => res.end('orphan')).listen(${PORT}), 300);
} else require('node:child_process').fork(__filename, ['child']).on('message', () => {
  require('node:fs').writeFileSync('debug.log', 'why');
  process.exit(8);
});`,
    ),
    // Until its write is saved, or 10 s, its end is not told.
    evalBefore: `${nativeReplicaProbeSource}
      observeNativeReplicaWrites((records) =>
        records.some((record) => record.path.endsWith('/debug.log')) ? new Promise(() => {}) : undefined); void 0`,
  });
  expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
    name: 'SandboxResidentExitError',
    exitCode: 8,
  });
});

test('storage that never answers does not hide the exit', async ({ page }) => {
  const outcome = await startBin(page, {
    ...asBin(
      'cli.cjs',
      "require('node:fs').writeFileSync('debug.log', 'why'); console.log('wrote'); process.exit(8);",
    ),
    evalBefore: `${nativeReplicaProbeSource}
      observeNativeReplicaWrites((records) =>
        records.some((record) => record.path.endsWith('/debug.log')) ? new Promise(() => {}) : undefined); void 0`,
  });
  expect(outcome.error, JSON.stringify(outcome)).toMatchObject({
    name: 'SandboxResidentExitError',
    exitCode: 8,
    stdout: 'wrote\n',
  });
});
