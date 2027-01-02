import {
  type NodeFileProgram,
  runNodeFileOracle,
} from '../browser-unit/fixtures/node-file-programs.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

for (const operation of ['install', 'build', 'locked build'] as const) {
  test(`toolchain ${operation} rejects a reported native persistence failure`, async ({ page }) => {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, operation, nativeReplicaProbeSource }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          while (!sandbox.runtime.isReady())
            await new Promise((resolve) => setTimeout(resolve, 10));
          await sandbox.fs.writeFile('/fault/package.json', '{"name":"fault","version":"1.0.0"}');
          await sandbox.fs.writeFile(
            '/fault/node_modules/.bin/build',
            "#!/usr/bin/env node\nimport('../build/cli.cjs');\n",
          );
          await sandbox.fs.writeFile(
            '/fault/node_modules/build/cli.cjs',
            `${operation === 'locked build' ? "Object.defineProperty(process, 'arch', {value:'lost',configurable:false});" : ''}
            require('node:fs').writeFileSync('/fault/output.txt', 'built');\n`,
          );
          const injected = await sandbox.runtime.eval(`
          ${nativeReplicaProbeSource}
          observeNativeReplicaWrites(records => {
            if (records.some(record => record.kind === 'file' && record.path === ${JSON.stringify(operation === 'install' ? '/fault/package-lock.json' : '/fault/output.txt')})) {
              throw new DOMException('native quota probe', 'QuotaExceededError');
            }
          });
        `);
          if (!injected.ok) throw new Error('native fault injection failed');
          try {
            if (operation === 'install')
              await sandbox.toolchain.install({ cwd: '/fault', registryUrl: '/npm-registry' });
            else
              await sandbox.toolchain.runBin({
                cwd: '/fault',
                binPath: '/fault/node_modules/.bin/build',
                args: [],
              });
            return { resolved: true, coi: crossOriginIsolated };
          } catch (error) {
            const inspected = error as Error;
            return {
              resolved: false,
              coi: crossOriginIsolated,
              ready: sandbox.runtime.isReady(),
              name: inspected.name,
              message: inspected.message,
            };
          }
        } finally {
          sandbox.dispose();
        }
      },
      { root, operation, nativeReplicaProbeSource },
    );
    expect(result.coi).toBe(false);
    if (operation === 'locked build') expect(result).toMatchObject({ ready: false });
    expect(result).toMatchObject({
      resolved: false,
      message: expect.stringContaining('native quota probe'),
    });
  });
}

for (const mode of ['command', 'runBin', 'arch', 'Error'] as const) {
  const replace = mode === 'arch' || mode === 'Error';
  test(`failed flush: ${mode} ${replace ? 'retires a lost realm' : 'keeps unsaved files after a locked global'}`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, mode, nativeReplicaProbeSource }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const binPath = '/fault/node_modules/.bin/save';
          await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../save.cjs');\n");
          await sandbox.fs.writeFile(
            '/fault/save.cjs',
            `${
              mode === 'arch'
                ? "Object.defineProperty(process,'arch',{value:'lost',configurable:false})"
                : mode === 'Error'
                  ? 'Error.stackTraceLimit=234; Object.freeze(Error)'
                  : "Object.defineProperty(globalThis,'locked',{value:1})"
            };
          require('node:fs').writeFileSync('/fault/unsaved','kept');`,
          );
          const injected = await sandbox.runtime.eval(`
          ${nativeReplicaProbeSource}
          const detach = observeNativeReplicaWrites(records => {
            if (records.some(record => record.path === '/fault/unsaved' && record.kind === 'file')) {
              detach();
              throw new DOMException('quota probe','QuotaExceededError');
            }
          });
        `);
          if (!injected.ok) throw Error('fault setup failed');
          let error: unknown;
          if (mode !== 'runBin') {
            const done = await sandbox.project({ root: '/fault' }).run('node save.cjs').completion;
            error = done.error?.message;
            if (mode !== 'command') {
              const next = await sandbox
                .project({ root: '/fault' })
                .run('node -e "console.log(process.arch, Error.stackTraceLimit)"').completion;
              return { error, worker: done.worker, next: next.stdout };
            }
          } else {
            error = await sandbox.toolchain
              .runBin({ cwd: '/fault', binPath, args: [] })
              .catch((e: Error) => e.message);
          }
          const content = await sandbox.fs.readFile('/fault/unsaved', 'utf8');
          const project = sandbox.project({ root: '/fault' });
          const retry = await project.run(
            `node -e "require('fs').writeFileSync('unsaved','healed')"`,
          ).completion;
          const next = await project.run(
            `node -e "console.log(typeof globalThis.locked, require('fs').readFileSync('unsaved','utf8'))"`,
          ).completion;
          return { error, content, worker: retry.worker, next: next.stdout };
        } finally {
          sandbox.dispose();
        }
      },
      { root, mode, nativeReplicaProbeSource },
    );
    expect(result).toEqual({
      error: expect.stringContaining('quota probe'),
      ...(replace
        ? { worker: 'replaced', next: 'wasm32 10\n' }
        : { content: 'kept', worker: 'replaced', next: 'undefined healed\n' }),
    });
  });
}

for (const lock of [
  'global',
  'env',
  'execArgv',
  'stdout',
  'stderr',
  'passThrough',
  'redirect',
  'stdin',
] as const) {
  test(`runBin throw after locking ${lock} preserves the memory workspace`, async ({ page }) => {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, lock }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const binPath = '/fault/node_modules/.bin/save';
          await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../save.cjs');\n");
          const output: [string, string][] = [];
          sandbox.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type === 'stdout' || event.type === 'stderr')
              output.push([event.type, event.chunk ?? '']);
          });
          const descriptor = lock === 'passThrough' || lock === 'redirect' || lock === 'stdin';
          const slot = descriptor && lock !== 'stdin' ? 'stdout' : lock;
          const value =
            lock === 'redirect'
              ? 'process.stderr'
              : descriptor
                ? "new (require('node:stream').PassThrough)()"
                : `process.${slot}`;
          const setup =
            lock === 'global'
              ? "Object.defineProperty(globalThis,'locked',{value:1})"
              : `Object.defineProperty(process,'${slot}',{value:${value},configurable:false,writable:false})`;
          await sandbox.fs.writeFile(
            '/fault/save.cjs',
            `${setup};
             process.stdout.guest = process.stderr.guest = true;
             require('node:fs').writeFileSync('report','written');
             throw Error('bad config');`,
          );
          const error = await sandbox.toolchain
            .runBin({ cwd: '/fault', binPath, args: [] })
            .catch((e: Error) => e.message);
          const content = await sandbox.fs.readFile('/fault/report', 'utf8');
          const next = [];
          for (const code of [7, 8]) {
            if (lock === 'stdin') sandbox.runtime.writeStdin('abc');
            const checkInput =
              lock === 'stdin'
                ? `
              const buf = Buffer.alloc(3);
              fs.readSync(0, buf, 0, 3, null);
              if (buf.toString() !== 'abc') throw Error('wrong fd 0');`
                : '';
            const probe = descriptor
              ? `const fs = require('node:fs');
                 fs.writeSync(1, 'out ${code}');
                 fs.writeSync(2, 'err ${code}');
                 ${checkInput}`
              : `for (const key of ['stdout', 'stderr']) {
                 if (process[key].guest && key !== '${lock}') throw Error('stale ' + key);
               }
               process.stdout.write('out ${code}');
               process.stderr.write('err ${code}');`;
            await sandbox.fs.writeFile('/fault/save.cjs', `${probe} process.exitCode = ${code};`);
            next.push(await sandbox.toolchain.runBin({ cwd: '/fault', binPath, args: [] }));
          }
          return {
            error,
            content,
            next,
            output,
            after: await sandbox.fs.readFile('/fault/report', 'utf8'),
          };
        } finally {
          sandbox.dispose();
        }
      },
      { root, lock },
    );
    expect(result).toEqual({
      error: 'bad config',
      content: 'written',
      next: [{ exitCode: 7 }, { exitCode: 8 }],
      output: [
        // Node's report, as any process writes it.
        ['stderr', expect.stringMatching(/^\/fault\/save\.cjs:4\n[\s\S]*\nError: bad config\n/u)],
        ['stdout', 'out 7\n'],
        ['stderr', 'err 7\n'],
        ['stdout', 'out 8\n'],
        ['stderr', 'err 8\n'],
      ],
      after: 'written',
    });
  });
}

test('after a refused save a program’s fsyncSync answers in the call: EIO for that file, another file synced; fs.fsync waits and is EIO', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, nativeReplicaProbeSource }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        while (!sandbox.runtime.isReady()) await new Promise((resolve) => setTimeout(resolve, 10));
        await sandbox.fs.writeFile(
          '/fault/sync.cjs',
          `const fs = require('node:fs');
const out = [];
const sync = (name, fd) => {
  try { fs.fsyncSync(fd); out.push(name + ' ok'); }
  catch (e) { out.push(name + ' ' + (e.code ?? e.name) + ' ' + e.syscall); }
};
const bad = fs.openSync('bad', 'w');
fs.writeSync(bad, 'x');
sync('first', bad);
setTimeout(() => {
  sync('bad', bad);
  fs.fsync(bad, (e) => {
    out.push('fsync ' + (e ? e.code : 'ok'));
    const good = fs.openSync('good', 'w');
    fs.writeSync(good, 'y');
    sync('good', good);
    console.log(out.join('; '));
  });
}, 1000);
`,
        );
        const injected = await sandbox.runtime.eval(`
          ${nativeReplicaProbeSource}
          const detach = observeNativeReplicaWrites(records => {
            if (records.some(record => record.path === '/fault/bad' && record.kind === 'file')) {
              detach();
              throw new DOMException('quota probe', 'QuotaExceededError');
            }
          });
        `);
        if (!injected.ok) throw Error('fault setup failed');
        const done = await sandbox.project({ root: '/fault' }).run('node sync.cjs').completion;
        return { coi: crossOriginIsolated, stdout: done.stdout, stderr: done.stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root, nativeReplicaProbeSource },
  );
  expect(result).toMatchObject({
    coi: false,
    stdout: 'first ok; bad EIO fsync; fsync EIO; good ok\n',
  });
});

// After a refused save (of `other`, a file of its own) a sync request waits for the drain before it, and one
// drain answers both fsyncs: an `exit()` or an uncaught throw in the first callback ends the program there,
// as live Node's process: no second callback, no late write saved (B05).
for (const [name, end] of [
  ['an exit()', 'process.exit(3)'],
  ['an uncaught throw', "throw new Error('first')"],
] as const)
  test(`after a refused save, two fsyncs one drain answers: ${name} in the first callback ends the program`, async ({
    page,
  }) => {
    const program: NodeFileProgram = {
      name,
      files: {
        'main.js': `const fs = require('node:fs'); const log = (s) => fs.writeSync(1, s + '\\n'); let n = 0;
process.on('exit', (c) => log('exit ' + c));
fs.writeFileSync('other', 'x');
setTimeout(() => {
  let save = 'kept'; try { fs.fsyncSync(fs.openSync('other', 'r+')); } catch (e) { save = e.code; }
  fs.writeFileSync('save', save);
  const fd = fs.openSync('f', 'w'); fs.writeSync(fd, 'x');
  const cb = (e) => { const i = ++n; log('cb ' + (e ? e.code : null)); if (i === 1) ${end};
    fs.writeFileSync('marker' + i, 'late'); };
  fs.fsync(fd, cb); fs.fsync(fd, cb);
}, 1000);
`,
      },
      argv: ['main.js'],
      witness: 'marker2',
    };
    const oracle = await runNodeFileOracle(program);
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, nativeReplicaProbeSource, source }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          while (!sandbox.runtime.isReady())
            await new Promise((resolve) => setTimeout(resolve, 10));
          await sandbox.fs.writeFile('/late/main.js', source);
          const injected = await sandbox.runtime.eval(`
            ${nativeReplicaProbeSource}
            const detach = observeNativeReplicaWrites(records => {
              if (records.some(record => record.path === '/late/other' && record.kind === 'file')) {
                detach();
                throw new DOMException('quota probe', 'QuotaExceededError');
              }
            });
          `);
          if (!injected.ok) throw Error('fault setup failed');
          const done = await sandbox.project({ root: '/late' }).run('node main.js').completion;
          const read = async (name: string) =>
            new TextDecoder().decode(await sandbox.fs.readFile(`/late/${name}`));
          const witness = await read('marker2').catch(() => 'absent');
          // The path under test: the save was refused before the program asked.
          const save = await read('save');
          return { save, stdout: `${done.stdout}witness=${witness}\n`, exitCode: done.exitCode };
        } finally {
          sandbox.dispose();
        }
      },
      { root, nativeReplicaProbeSource, source: program.files['main.js'] },
    );
    expect(result).toEqual({ save: 'EIO', stdout: oracle.stdout, exitCode: oracle.exitCode });
  });
