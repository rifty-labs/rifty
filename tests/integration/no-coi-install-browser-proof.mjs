import assert from 'node:assert/strict';
import { withClientServer } from './client-bundle-browser-proof.mjs';

export async function provePackedInstallLoading(root, report) {
  const worker = report.rows.find((row) => row.name === 'toolchain');
  assert(worker.installLoad, 'toolchain has no first-use install entry');
  assert(worker.savedLoad, 'toolchain has no first-use saved-toolchain entry');
  assert.deepEqual(
    worker.eager.filter((path) => worker.install.includes(path)),
    [],
    'install machinery remains in the eager toolchain graph',
  );
  assert(worker.installer.length > 0, 'toolchain has no installer provenance');
  assert.deepEqual(
    worker.snapshotRoute.filter((path) => worker.installer.includes(path)),
    [],
    'the snapshot route (apply, a saved open, runBin) reaches the installer',
  );
  await withClientServer(root, async (browser, base) => {
    const host = report.rows.find((row) => row.name === 'toolchainHost').entry;
    await provePendingImport(browser, base, host, worker);
    await proveShellLoadsOnCommand(browser, base, host, worker);
    await provePartsLoadOnUse(browser, base, host, worker);
    for (const operation of ['install', 'restore'])
      for (const fault of [false, true]) {
        // Restore reads the saved tree only: its first-use module is the saved toolchain's.
        const firstUse = operation === 'install' ? worker.installLoad : worker.savedLoad;
        const context = await browser.newContext();
        try {
          const page = await context.newPage();
          const requests = [];
          page.on('request', (request) => requests.push(new URL(request.url()).pathname));
          if (fault) await page.route(`${base}${firstUse}`, (route) => route.abort());
          await page.goto(base);
          const before = await page.evaluate(
            async ({ host, worker }) => {
              const { spawnToolchainRuntime } = await import(host);
              const runtime = spawnToolchainRuntime({ workerUrl: worker });
              globalThis.installProof = { runtime, output: '' };
              runtime.on((event) => {
                if (event.type === 'stdout') globalThis.installProof.output += event.chunk;
              });
              await runtime.toolchainReady;
              await runtime.fs.writeFile(
                '/workspace/package.json',
                '{"name":"lazy-install-probe","version":"1.0.0"}',
              );
              await runtime.fs.writeFile('/before.txt', 'before');
              return {
                eval: await runtime.eval('console.log(40+2);void 0'),
                value: await runtime.fs.readFile('/before.txt', 'utf8'),
              };
            },
            { host, worker: worker.entry },
          );
          assert.equal(before.eval.ok, true);
          assert.equal(before.value, 'before');
          assert(
            !requests.some((path) => worker.install.includes(path)),
            'boot/eval/fs fetched install machinery',
          );
          assert(
            !requests.includes(firstUse),
            `boot/eval/fs fetched ${operation}'s first-use module`,
          );
          assert(
            !requests.some((path) => worker.twinPreparation.includes(path)),
            'boot/eval/fs fetched twin preparation',
          );
          const result = await page.evaluate(
            async ({ operation, registryUrl }) => {
              const { runtime } = globalThis.installProof;
              let error = null;
              try {
                if (operation === 'install')
                  await runtime.toolchain.install({ cwd: '/workspace', registryUrl });
                else
                  await runtime.restoreToolchainState({
                    cwd: '/workspace',
                    bindings: [],
                    vfsBackend: 'memory',
                    files: [{ path: '/restored.txt', data: new TextEncoder().encode('restored') }],
                  });
              } catch (e) {
                error = { name: e.name, message: e.message };
              }
              await runtime.fs.writeFile('/after.txt', 'after');
              const evaluated = await runtime.eval('console.log(6*7);void 0');
              const value = await runtime.fs.readFile('/after.txt', 'utf8');
              const restored =
                operation === 'restore'
                  ? await runtime.fs.readFile('/restored.txt', 'utf8').catch(() => null)
                  : null;
              const state = runtime.snapshotToolchainState();
              return {
                error,
                evaluated,
                value,
                restored,
                state: state && { cwd: state.cwd, bindings: state.bindings },
                output: globalThis.installProof.output,
              };
            },
            { operation, registryUrl: `${base}/registry` },
          );
          assert(
            requests.includes(firstUse),
            `first ${operation} never fetched its first-use module`,
          );
          assert.equal(result.evaluated.ok, true);
          assert.equal(result.value, 'after');
          assert.equal(result.output.trim(), '42\n42');
          if (fault) {
            assert.match(
              result.error?.message ?? '',
              /Failed to fetch dynamically imported module/u,
            );
            assert.equal(result.state, null);
            if (operation === 'restore')
              assert.equal(result.restored, null, 'a failed restore load wrote the recovery image');
          } else {
            assert.equal(result.error, null);
            assert.deepEqual(result.state, { cwd: '/workspace', bindings: [] });
            if (operation === 'restore') assert.equal(result.restored, 'restored');
            await page.evaluate(
              async ({ operation, registryUrl }) => {
                const { runtime } = globalThis.installProof;
                if (operation === 'install')
                  await runtime.toolchain.install({ cwd: '/workspace', registryUrl });
                else await runtime.restoreToolchainState(runtime.snapshotToolchainState());
              },
              { operation, registryUrl: `${base}/registry` },
            );
          }
          if (operation === 'restore')
            assert.deepEqual(
              requests.filter((path) => worker.installer.includes(path)),
              [],
              'restore fetched the installer',
            );
          assert.equal(
            requests.filter((path) => path === firstUse).length,
            1,
            'first-use module must be reused',
          );
          await page.evaluate(() => globalThis.installProof.runtime.dispose());
        } finally {
          await context.close();
        }
      }
  });
}

/** install and runBin fetch neither shell nor git; the first command fetches them and runs. */
async function proveShellLoadsOnCommand(browser, base, host, worker) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const requests = [];
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));
    const shellRequests = () => requests.filter((path) => worker.shell.includes(path));
    await page.goto(base);
    const bin = await page.evaluate(
      async ({ host, worker, registryUrl }) => {
        const { spawnToolchainRuntime } = await import(host);
        const runtime = spawnToolchainRuntime({ workerUrl: worker });
        globalThis.shellProof = { runtime };
        await runtime.toolchainReady;
        await runtime.fs.writeFile(
          '/workspace/package.json',
          '{"name":"lazy-shell-probe","version":"1.0.0"}',
        );
        await runtime.toolchain.install({ cwd: '/workspace', registryUrl });
        const binPath = '/workspace/node_modules/.bin/probe';
        await runtime.fs.writeFile('/workspace/bin.js', 'process.exitCode = 7;');
        await runtime.fs.writeFile(binPath, "import('../../bin.js')");
        return await runtime.toolchain.runBin({ cwd: '/workspace', binPath, args: [] });
      },
      { host, worker: worker.entry, registryUrl: `${base}/registry` },
    );
    assert.equal(bin.exitCode, 7);
    assert.deepEqual(shellRequests(), [], 'boot, install or runBin fetched the shell or git');
    const runs = await page.evaluate(async () => {
      const { runtime } = globalThis.shellProof;
      const results = [];
      for (const command of ['echo one && git init && git status --porcelain', 'no-such-program']) {
        let output = '';
        const { result } = runtime.command(
          { project: { root: '/workspace' }, command, cwd: '/workspace', env: {} },
          {
            started() {},
            output(chunk) {
              output += chunk;
            },
          },
        );
        const { status, exitCode } = await result;
        results.push({ status, exitCode, output });
      }
      runtime.dispose();
      return results;
    });
    assert(shellRequests().length > 0, 'the first command fetched no shell');
    assert.equal(runs[0].exitCode, 0, runs[0].output);
    assert.match(
      runs[0].output,
      /^one\nInitialized empty Git repository in \/workspace\/\.git\/\n/u,
    );
    assert.match(runs[0].output, /^\?\? package\.json$/mu);
    assert.equal(runs[1].status, 'exited');
    assert.equal(runs[1].exitCode, 127);
    assert.match(runs[1].output, /no-such-program: command not found/u);
  } finally {
    await context.close();
  }
}

/**
 * An install fetches the stamp authority and npm-client's `semver`, a saved open the `semver` its lock
 * reading needs, the first project command the npm command, none of these the twin hook. A failed load names the file, leaves no install, and a new
 * Worker installs: a realm keeps a failed `import()` (html#6768), so it cannot retry itself.
 */
async function provePartsLoadOnUse(browser, base, host, worker) {
  const context = await browser.newContext();
  try {
    /** One page and Worker over the context's OPFS; `fetched` = the parts it asked for. */
    const open = async (blocked = []) => {
      const page = await context.newPage();
      const requests = [];
      page.on('request', (request) => requests.push(new URL(request.url()).pathname));
      for (const path of blocked) await page.route(`${base}${path}`, (route) => route.abort());
      await page.goto(base);
      const backend = await page.evaluate(
        async ({ host, worker }) => {
          const { spawnToolchainRuntime } = await import(host);
          const runtime = spawnToolchainRuntime({
            workerUrl: worker,
            storage: { namespace: 'install-parts', persistence: 'required' },
          });
          globalThis.partsProof = { runtime };
          return await runtime.toolchainReady;
        },
        { host, worker: worker.entry },
      );
      assert.equal(backend, 'opfs');
      return {
        fetchedTwins: () => requests.some((path) => worker.twinPreparation.includes(path)),
        fetchedInstaller: () => requests.filter((path) => worker.installer.includes(path)),
        fetched: () =>
          Object.keys(worker.parts).filter((part) =>
            requests.some((path) => worker.parts[part].includes(path)),
          ),
        run: (operation, argument) => page.evaluate(operation, argument),
        async close() {
          await page.evaluate(() => globalThis.partsProof.runtime.dispose());
          await page.close();
        },
      };
    };
    const registryUrl = `${base}/registry`;
    const install = async ({ registryUrl }) => {
      const { runtime } = globalThis.partsProof;
      await runtime.fs.writeFile(
        '/workspace/package.json',
        '{"name":"parts-on-use","version":"1.0.0"}',
      );
      let error = null;
      try {
        await runtime.toolchain.install({ cwd: '/workspace', registryUrl });
      } catch (e) {
        error = e.message;
      }
      const entries = await runtime.fs.readdir('/workspace');
      return { error, entries: entries.map((entry) => entry.name).sort() };
    };

    const booted = await open();
    assert.deepEqual(booted.fetched(), [], 'boot');
    await booted.close();

    const failed = await open(worker.parts.claims);
    const refusal = await failed.run(install, { registryUrl });
    assert.match(refusal.error ?? '', /Failed to fetch dynamically imported module: .+\.js/u);
    assert.deepEqual(refusal.entries, ['package.json'], 'a failed load left half an install');
    await failed.close();

    const installing = await open();
    const installed = await installing.run(install, { registryUrl });
    assert.equal(installed.error, null);
    assert(installed.entries.includes('package-lock.json'));
    assert.deepEqual(installing.fetched(), ['claims', 'semver'], 'a programmatic install');
    assert(!installing.fetchedTwins(), 'programmatic install fetched twin preparation');
    await installing.close();

    const saved = await open();
    const exitCode = await saved.run(async () => {
      const { runtime } = globalThis.partsProof;
      await runtime.toolchain.open({ cwd: '/workspace' });
      const binPath = '/workspace/node_modules/.bin/probe';
      await runtime.fs.mkdir('/workspace/node_modules/.bin', { recursive: true });
      await runtime.fs.writeFile('/workspace/bin.js', 'process.exitCode = 7;');
      await runtime.fs.writeFile(binPath, "import('../../bin.js')");
      return (await runtime.toolchain.runBin({ cwd: '/workspace', binPath, args: [] })).exitCode;
    });
    assert.equal(exitCode, 7);
    assert(saved.fetchedTwins(), 'Node launch never fetched twin preparation');
    assert.deepEqual(saved.fetched(), ['semver'], 'a saved project: open and runBin');
    assert.deepEqual(
      saved.fetchedInstaller(),
      [],
      'a saved project: open and runBin fetched the installer',
    );
    // Restore onto the same OPFS backend: no recovery image to write, still no installer.
    await saved.run(async () => {
      const { runtime } = globalThis.partsProof;
      await runtime.restoreToolchainState(runtime.snapshotToolchainState());
    });
    assert.deepEqual(saved.fetchedInstaller(), [], 'a same-backend restore fetched the installer');
    const exec = async ({ command, registryUrl }) => {
      let output = '';
      const { result } = globalThis.partsProof.runtime.command(
        {
          project: { root: '/workspace' },
          command,
          cwd: '/workspace',
          env: {},
          registryUrl,
        },
        {
          started() {},
          output(chunk) {
            output += chunk;
          },
        },
      );
      return { exitCode: (await result).exitCode, output };
    };
    const plain = await saved.run(exec, { command: 'node bin.js', registryUrl });
    assert.equal(plain.exitCode, 7, plain.output);
    // `npm run` and the table live in npm-scripts.ts: a shell without an install asks for no installer.
    assert.deepEqual(saved.fetched(), ['semver'], 'a command that installs nothing');
    const command = await saved.run(exec, { command: 'npm install', registryUrl });
    assert.equal(command.exitCode, 0, command.output);
    assert.deepEqual(
      saved.fetched(),
      ['claims', 'npmCommand', 'semver'],
      '`npm install` as a command',
    );
    await saved.close();
  } finally {
    await context.close();
  }
}

async function provePendingImport(browser, base, host, worker) {
  const context = await browser.newContext();
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let requested;
  const fetched = new Promise((resolve) => {
    requested = resolve;
  });
  try {
    const page = await context.newPage();
    let count = 0;
    await page.route(`${base}${worker.installLoad}`, async (route) => {
      count++;
      requested();
      await held;
      await route.continue();
    });
    await page.goto(base);
    await page.evaluate(
      async ({ host, worker, registryUrl }) => {
        const { spawnToolchainRuntime } = await import(host);
        const runtime = spawnToolchainRuntime({ workerUrl: worker });
        globalThis.pendingProof = { runtime, registryUrl };
        await runtime.toolchainReady;
        await runtime.fs.writeFile(
          '/workspace/package.json',
          '{"name":"pending-import","version":"1.0.0"}',
        );
        globalThis.pendingProof.first = runtime.toolchain
          .install({ cwd: '/workspace', registryUrl })
          .then(
            () => null,
            (error) => ({ name: error.name, message: error.message }),
          );
      },
      { host, worker: worker.entry, registryUrl: `${base}/registry` },
    );
    let timer;
    try {
      await Promise.race([
        fetched,
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('first install did not request deferred code')),
            10000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    const rejected = await page.evaluate(async () => {
      const { runtime, registryUrl } = globalThis.pendingProof;
      try {
        await runtime.toolchain.install({ cwd: '/workspace', registryUrl });
        return null;
      } catch (error) {
        return error.name;
      }
    });
    assert.equal(rejected, 'SandboxToolchainBusyError');
    release();
    assert.equal(await page.evaluate(() => globalThis.pendingProof.first), null);
    await page.evaluate(async () => {
      const { runtime, registryUrl } = globalThis.pendingProof;
      await runtime.toolchain.install({ cwd: '/workspace', registryUrl });
      runtime.dispose();
    });
    assert.equal(count, 1);
  } finally {
    release();
    await context.close();
  }
}
