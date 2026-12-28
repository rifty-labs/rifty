import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine } from '../browser-unit/fixtures.ts';
import { shellLine, terminalLineSync } from '../fixtures/terminal-oracle.ts';

// graceful-fs/polyfills.js:3–25 as shipped with Node 24.16.0's npm.
const graceful = `
var origCwd = process.cwd
var cwd = null

var platform = process.env.GRACEFUL_FS_PLATFORM || process.platform

process.cwd = function() {
  if (!cwd)
    cwd = origCwd.call(process)
  return cwd
}
try {
  process.cwd()
} catch (er) {}

// This check is needed until node.js 12 is required
if (typeof process.chdir === 'function') {
  var chdir = process.chdir
  process.chdir = function (d) {
    cwd = null
    chdir.call(process, d)
  }
  if (Object.setPrototypeOf) Object.setPrototypeOf(process.chdir, chdir)
}
`;

interface Row {
  name: string;
  change: string;
  read: string;
  // A locked slot retires at the command boundary only. The second segment
  // still runs in that realm, or fails during stdio setup on a frozen process.
  residue?: string | 'frozen';
  seed?: string;
  runBinStdin?: string;
  /** The second program of a line is refused by name (`no-coi.nodeAfterLiveExit`). */
  refusedInLine?: true;
}

const rows: Row[] = [
  {
    name: 'graceful-fs cwd cache',
    change: graceful,
    read: "console.log(process.cwd().split('/').pop(), Object.getPrototypeOf(process.chdir) === Function.prototype)",
  },
  {
    name: 'environment data and a cluster of the program before',
    change:
      "require('worker_threads').setEnvironmentData('a', 2); const cluster = require('cluster'); cluster.on('message', () => {}); cluster.setupPrimary({ silent: true });",
    read: "const cluster = require('cluster'); console.log(require('worker_threads').getEnvironmentData('a'), cluster.listenerCount('message'), cluster.settings.silent)",
  },
  {
    // Only an exit leaves one: the program waits for its requests, and the realm that has one goes with it.
    name: 'a request of the program before, left open',
    change:
      "const server = require('http').createServer(() => process.exit()).listen(0, () => require('http').get({ port: server.address().port }));",
    read: 'console.log(process.getActiveResourcesInfo().join())',
    residue: '',
    refusedInLine: true,
  },
  {
    name: 'removeAllListeners replaces the event table',
    change: "process.once('exit', () => process.exitCode = 42); process.removeAllListeners();",
    read: "console.log(process.listenerCount('exit'))",
  },
  {
    name: 'descriptor fields inherited at exit',
    change: "process.on('exit', () => { Object.prototype.value = 1; delete process._exiting });",
    read: 'console.log(process._exiting)',
  },
  {
    name: 'inherited configurable cannot lock the next listener table',
    change: 'Object.prototype.configurable = false;',
    read: "console.log(Object.getOwnPropertyDescriptor(process, '_events').configurable)",
  },
  {
    name: 'events getter installed at exit',
    change:
      "process.on('exit', () => Object.defineProperty(process, '_events', {get(){throw Error('read')}, configurable:true}));",
    read: "console.log(process.listenerCount('exit'))",
  },
  {
    name: 'frozen listener tables',
    change:
      "for(const emitter of [process,process.stdout]) {emitter.on('guest',()=>{}); Object.freeze(emitter._events)}",
    read: "for(const emitter of [process,process.stdout]) console.log(emitter.listenerCount('guest'))",
  },
  {
    name: 'methods and deletion',
    change: `for (const k of ['umask','emitWarning','exit','nextTick']) process[k] = function guest(){};
      delete process.chdir;`,
    read: `for (const k of ['umask','emitWarning','exit','nextTick','chdir'])
      console.log(k, typeof process[k], process[k]?.name === 'guest');`,
  },
  {
    name: 'symbols, non-enumerables, accessors and attributes',
    change: `process[Symbol.for('guest')] = 1;
      Object.defineProperty(process, '__proto__', { value: 1, configurable: true });
      Object.defineProperty(process, 'umask', { get(){ throw Error('read'); }, configurable: true });
      Object.defineProperty(process, 'cwd', { enumerable: false, writable: false });
      delete process._exiting;`,
    read: `console.log(Object.hasOwn(process, Symbol.for('guest')), Object.hasOwn(process, '__proto__'));
      for (const k of ['umask','cwd','_exiting']) {
        const d = Object.getOwnPropertyDescriptor(process,k);
        console.log(k, typeof d?.value, typeof d?.get, typeof d?.set, d?.enumerable, d?.writable, d?.configurable);
      }`,
  },
  {
    name: 'host swaps survive guest descriptors',
    change: `for (const k of ['stdin','stdout','stderr','argv','execArgv','env'])
      Object.defineProperty(process,k,{value: {guest: true}, writable:false, configurable:true});`,
    read: `for (const k of ['stdin','stdout','stderr','argv','execArgv','env']) console.log(k, !!process[k].guest);
      console.log(process.mainModule === require.main, typeof process.stdout.write, typeof process.stdin.on);`,
  },
  {
    name: 'guest env getter',
    change:
      "Object.defineProperty(process, 'env', {get(){throw Error('read env')}, configurable:true});",
    read: 'console.log(typeof process.env)',
  },
  {
    name: 'process and chdir prototypes',
    change: `for (const obj of [process, process.chdir])
      Object.setPrototypeOf(obj, { guest:true, __proto__: Object.getPrototypeOf(obj) });`,
    read: 'console.log(!!process.guest, !!process.chdir.guest)',
  },
  {
    name: 'stdin slot restored, host stdin stays destroyed across runBin',
    change:
      "process.stdin.destroy(); Object.defineProperty(process,'stdin',{value:{guest:true}, configurable:true});",
    read: 'console.log(process.stdin.destroyed, !!process.stdin.guest)',
    runBinStdin: 'true false\n',
  },
  {
    name: 'stdout and stderr write',
    change: 'process.stdout.write = process.stderr.write = function guest(){};',
    read: `console.log(process.stdout.write.name === 'guest', process.stderr.write.name === 'guest');`,
  },
  {
    name: 'locked symbol global and shared fs',
    change: `Object.defineProperty(globalThis, Symbol.for('signal-exit emitter'), {value:1});
      require('fs').guest = true;
      process.cwd = () => '/ss/app';`,
    read: `console.log(process.cwd().split('/').pop(), typeof globalThis[Symbol.for('signal-exit emitter')], !!require('fs').guest)`,
    residue: 'warm number true\n',
  },
  {
    name: 'changed locked string global',
    seed: "Object.defineProperty(globalThis,'locked',{value:0,writable:true})",
    change: 'globalThis.locked = 1',
    read: 'console.log(typeof globalThis.locked)',
    residue: 'number\n',
  },
  {
    name: 'locked addition',
    change: "Object.defineProperty(process, Symbol.for('guest'), {value:1})",
    read: "console.log(typeof process[Symbol.for('guest')])",
    residue: 'number\n',
  },
  {
    name: 'non-configurable method',
    change: "Object.defineProperty(process, 'cwd', {configurable:false})",
    read: "console.log(Object.getOwnPropertyDescriptor(process, 'cwd').configurable)",
    residue: 'false\n',
  },
  {
    name: 'non-extensible process',
    change: 'Object.preventExtensions(process)',
    read: 'console.log(Object.isExtensible(process))',
    residue: 'false\n',
  },
  {
    name: 'frozen process',
    change: 'process.on("unused", () => {}); process.exitCode = 9; Object.freeze(process)',
    read: 'console.log(Object.isFrozen(process), process.exitCode)',
    residue: 'frozen',
  },
];

/** Each entry on pipes (a project command's stdio), or as a terminal line. */
async function oracle({ change, read }: Row, terminal = false) {
  const dir = await mkdtemp(join(tmpdir(), 'process-state-'));
  try {
    const results = [];
    for (const [name, source] of [
      ['app', change],
      ['warm', read],
    ] as const) {
      const cwd = join(dir, name);
      await mkdir(cwd);
      await writeFile(join(cwd, 'entry.cjs'), source);
      const { status, stdout, stderr } = terminal
        ? terminalLineSync(shellLine([process.execPath, 'entry.cjs']), { cwd, env: {} })
        : spawnSync(process.execPath, ['entry.cjs'], { cwd, encoding: 'utf8', env: {} });
      expect(stderr).toBe('');
      results.push({ exitCode: status, stdout });
    }
    return results;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

for (const row of rows) {
  for (const mode of ['commands', 'line', 'runBin'] as const) {
    test(`${mode} process state: ${row.name}`, async ({ page }) => {
      test.setTimeout(120_000);
      const native = await oracle(row);
      await page.goto('/no-coi-harness.html');
      const observed = await page.evaluate(
        async ({ root, mode, change, read, separator, seed }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            toolchain: {
              workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-toolchain-memory-worker.ts`,
            },
          });
          const project = sandbox.project({ root: '/ss' });
          let stdout = '';
          let resets = 0;
          const off = sandbox.runtime.on(
            (event: { type: string; chunk?: string; reason?: string }) => {
              if (event.type === 'stdout') stdout += event.chunk ?? '';
              if (event.type === 'exit' && event.reason === 'reset') resets++;
            },
          );
          try {
            if (seed && !(await sandbox.runtime.eval(seed)).ok) throw Error('global setup failed');
            await sandbox.fs.writeFile('/ss/app/entry.cjs', change);
            await sandbox.fs.writeFile('/ss/warm/entry.cjs', read);
            if (mode === 'line')
              return [
                await project.run(
                  `cd app && node entry.cjs ${separator} cd ../warm && node entry.cjs`,
                ).completion,
              ];
            const results = [];
            for (const dir of ['app', 'warm']) {
              if (mode === 'commands') {
                results.push(await project.run('node entry.cjs', { cwd: dir }).completion);
              } else {
                const cwd = `/ss/${dir}`;
                const binPath = `${cwd}/node_modules/.bin/program`;
                await sandbox.fs.writeFile(
                  binPath,
                  "#!/usr/bin/env node\nimport('../../entry.cjs');\n",
                );
                stdout = '';
                resets = 0;
                const result = await sandbox.toolchain
                  .runBin({ cwd, binPath, args: [] })
                  .catch((error: Error) => ({ rejection: error.message }));
                results.push({ ...result, stdout, worker: resets ? 'replaced' : 'retained' });
              }
            }
            return results;
          } finally {
            off();
            sandbox.dispose();
          }
        },
        {
          root: process.cwd().replaceAll('\\', '/'),
          mode,
          seed: row.seed,
          change: row.change,
          read: row.read,
          separator: native[0]!.exitCode ? ';' : '&&',
        },
      );
      const label = JSON.stringify({ node: process.version, native, observed });
<<<<<<< 0a371d11a23b40991d26960f82a5b0fe0476ba30
      const worker = row.residue !== undefined ? 'replaced' : 'retained';
      if (row.sharedIntrinsic) {
        // As on main, Object.prototype.value breaks the CJS namespace getter after
        // the next entry prints. Its _exiting value and the first exit must match Node.
        expect(native[1]!.exitCode).toBe(0);
        const message = expect.stringContaining('Invalid property descriptor');
        const last = {
          stdout: native[1]!.stdout,
          worker,
          ...(mode === 'runBin' ? { rejection: message } : { exitCode: 1, stderr: message }),
        };
        expect(observed, label).toMatchObject(
          mode === 'line' ? [last] : [{ ...native[0], worker }, last],
        );
      } else if (mode === 'line') {
=======
      const worker = row.residue ? 'replaced' : 'retained';
      if (mode === 'line') {
>>>>>>> f32f9e0b81
        if (row.residue === 'frozen') {
          expect(observed[0], label).toMatchObject({ exitCode: 1, stdout: '', worker });
          expect(observed[0].stderr).toContain('stdin');
        } else if (row.refusedInLine) {
          expect(observed[0], label).toMatchObject({ exitCode: 1, stdout: '', worker });
          expect(observed[0].stderr).toContain('no-coi.nodeAfterLiveExit');
        } else {
          if (row.residue) expect(row.residue).not.toBe(native[1]!.stdout);
          expect(observed, label).toMatchObject([
            {
              exitCode: native[1]!.exitCode,
              stdout: native[0]!.stdout + (row.residue ?? native[1]!.stdout),
              worker,
            },
          ]);
        }
      } else {
        const stdout = mode === 'runBin' ? row.runBinStdin : undefined;
        if (stdout) expect(stdout).not.toBe(native[1]!.stdout);
        expect(observed, label).toMatchObject([
          { ...native[0], worker },
          { ...native[1], stdout: stdout ?? native[1]!.stdout, worker: 'retained' },
        ]);
      }
    });
  }
}

test('a file one runtime.eval writes or removes is so for the next', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const said = await page.evaluate(
    async (root) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-toolchain-memory-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/own/x.js', 'module.exports = "own"');
        for (const code of [
          `own('./x.js')`,
          `(require('node:fs').writeFileSync('/own/package.json', '{"name":"me","exports":"./x.js"}'), 'written')`,
          `own('me')`,
        ]) {
          const ran = await sandbox.runtime.eval(
            `{ const own = require('node:module').createRequire('/own/a.js'); require('node:fs').appendFileSync('/said', ${code} + ' '); }`,
          );
          if (!ran.ok) return ran.error.message;
        }
        // A module that throws while it loads leaves Node's cache of found files on.
        await sandbox.fs.writeFile('/own/part.js', '');
        await sandbox.fs.writeFile('/own/part.json', '"json"');
        await sandbox.fs.writeFile(
          '/own/throws.cjs',
          `require('./part'); require('node:fs').rmSync('/own/part.js'); throw require.resolve('../own/part');`,
        );
        for (const code of [
          `__riftyImport('/own/throws.cjs').catch(said)`,
          `said(require('node:module').createRequire('/own/a.js')('../own/./part'))`,
        ]) {
          const ran = await sandbox.runtime.eval(
            `{ const said = (text) => require('node:fs').appendFileSync('/said', text + ' '); ${code}; }`,
          );
          if (!ran.ok) return ran.error.message;
        }
        return await sandbox.fs.readFile('/said', 'utf8');
      } finally {
        sandbox.dispose();
      }
    },
    process.cwd().replaceAll('\\', '/'),
  );
  expect(said).toBe('own written own /own/part.js json ');
});

test('a file one command found and removed is looked for by the next', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const ran = await page.evaluate(
    async (root) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/tests/no-coi/fixtures/no-coi-toolchain-memory-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/app' });
        for (const [path, text] of Object.entries({
          'part.js': '',
          'part.json': '"json"',
          // A module that throws while it loads leaves Node's cache of found files on.
          'throws.cjs': `require('./part'); require('node:fs').rmSync('part.js'); throw require.resolve('../app/part');`,
          'swap.mjs': `await import('./throws.cjs').catch(console.log);`,
          'late.mjs': `import { createRequire } from 'node:module';
console.log(createRequire(import.meta.url)('./part'));`,
        }))
          await project.fs.writeFile(path, text);
        const results = [];
        for (const line of ['node swap.mjs', 'node late.mjs']) {
          const { stdout, stderr, worker } = await project.run(line).completion;
          results.push([stdout + stderr, worker]);
        }
        return results;
      } finally {
        sandbox.dispose();
      }
    },
    process.cwd().replaceAll('\\', '/'),
  );
  // One realm runs both; Node, a process each, says the same.
  expect(ran).toEqual([
    ['/app/part.js\n', 'retained'],
    ['json\n', 'retained'],
  ]);
});

test('COI control: graceful-fs ends with its kernel Worker', async ({ page }) => {
  test.setTimeout(120_000);
  const row = rows[0]!;
  const native = await oracle(row, true);
  const port = Number(process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412);
  await page.goto(`http://localhost:${port}/unit-harness.html`);
  await expect(page.locator('#browser-unit-harness')).toHaveAttribute('data-status', 'ready');
  await bootOwner(page, {
    workspaceId: 'coi-process-state',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const run = (source: string) =>
      `node -e "eval(Buffer.from('${Buffer.from(source).toString('base64')}','base64').toString())"`;
    const result = await execLine(
      page,
      `mkdir app warm && cd app && ${run(row.change)} && cd ../warm && ${run(row.read)}`,
    );
    expect(result.exit, result.out).toBe(native[1]!.exitCode);
    expect(result.out).toContain(native[1]!.stdout.trim());
  } finally {
    await closeOwner(page);
  }
});

for (const when of ['live', 'between calls', 'before an idle bin'] as const) {
  test(`runBin receives runtime.writeStdin: ${when}`, async ({ page }) => {
    const source =
      when === 'live'
        ? `
    const hold = setInterval(() => {}, 1000);
    process.stdin.once('data', chunk => { clearInterval(hold); console.log(String(chunk)) });
    process.stdin.once('end', () => clearInterval(hold));
    console.log('accept');
  `
        : `
    const timeout = setTimeout(() => console.log('timeout'), 1000);
    process.stdin.once('data', chunk => { clearTimeout(timeout); console.log('data', String(chunk)) });
  `;
    const native = spawnSync(process.execPath, ['-e', source], { input: 'abc', encoding: 'utf8' });
    expect(native.stdout).toBe(when === 'live' ? 'accept\nabc\n' : 'data abc\n');
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, source, when }) => {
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
          const binPath = '/ss/node_modules/.bin/input';
          await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../../entry.cjs');\n");
          await sandbox.fs.writeFile(
            '/ss/entry.cjs',
            `if (process.argv[2] !== 'idle') { ${source} }`,
          );
          let stdout = '';
          sandbox.runtime.on((event: { type: string; chunk?: string }) => {
            if (event.type !== 'stdout') return;
            stdout += event.chunk;
            if (event.chunk === 'accept\n') sandbox.runtime.writeStdin('abc');
          });
          if (when === 'before an idle bin') sandbox.runtime.writeStdin('abc');
          if (when !== 'live') {
            const idle = await sandbox.toolchain.runBin({ cwd: '/ss', binPath, args: ['idle'] });
            if (idle.exitCode !== 0) throw Error('idle bin failed');
          }
          if (when === 'between calls') sandbox.runtime.writeStdin('abc');
          const result = await sandbox.toolchain.runBin({ cwd: '/ss', binPath, args: [] });
          return { ...result, stdout };
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd(), source, when },
    );
    expect(result).toEqual({ exitCode: native.status, stdout: native.stdout });
  });
}
