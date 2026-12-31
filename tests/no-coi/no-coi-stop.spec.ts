// Stop is Ctrl-C: a program that does not listen for SIGINT ends at once, as in Node, and the
// project's files stay in memory storage, whatever the program was doing.
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registryLock } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const MADE = "require('node:fs').writeFileSync('made.txt', 'by the program');";
const SERVE =
  "require('node:http').createServer((q, s) => s.end('hi')).listen(4581, () => console.log('up'));";

interface Program {
  readonly source: string;
  readonly file?: string;
  /** The program goes on after SIGINT: Node's side is killed. */
  readonly outlives?: true;
  /** Something of it cannot be ended in place: a new Worker gets the files. */
  readonly replaced?: true;
}
const programs: Readonly<Record<string, Program>> = {
  'a server': { source: `${MADE} ${SERVE}` },
  'a server in a child': {
    source: `${MADE} const child = require('node:child_process').spawn('node', ['-e', ${JSON.stringify(SERVE)}]);
child.stdout.on('data', (d) => process.stdout.write(d)); child.on('exit', () => console.log('heard its end'));`,
  },
  'a timer, no exit event': {
    source: `${MADE} process.on('exit', () => console.log('exit')); setInterval(() => {}, 1000); console.log('up');`,
  },
  'an await that never settles': {
    file: 'main.mjs',
    source: `import fs from 'node:fs'; fs.writeFileSync('made.txt', 'by the program'); console.log('up'); await new Promise((r) => setInterval(() => {}, 1000));`,
    replaced: true,
  },
  'a listener that closes the server': {
    source: `${MADE} const server = require('node:http').createServer().listen(4581, () => console.log('up'));
process.on('SIGINT', (...args) => { console.log(...args); server.close(() => console.log('closed')); });`,
  },
  'a listener that saves a file, then exits': {
    source: `process.on('SIGINT', async () => { await require('node:fs/promises').writeFile('made.txt', 'by the listener'); console.log('saved'); process.exit(); });
setInterval(() => {}, 1000); console.log('up');`,
  },
  'a listener that exits with 5': {
    source: `${MADE} process.on('SIGINT', () => setTimeout(() => process.exit(5), 20)); setInterval(() => {}, 1000); console.log('up');`,
  },
  'a listener that ignores it': {
    source: `${MADE} process.on('SIGINT', () => console.log('no')); setInterval(() => {}, 1000); console.log('up');`,
    outlives: true,
    replaced: true,
  },
};

/** Its stdout, its status as a shell's `$?` and the file it made, once SIGINT ended it (or half a second later). */
async function onNode(
  program: Program,
): Promise<{ out: string; made: string; exitCode: number | null }> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-stop-'));
  const file = program.file ?? 'main.cjs';
  try {
    await writeFile(join(cwd, file), program.source);
    const child = spawn(process.execPath, [file], {
      cwd,
      stdio: ['ignore', 'pipe', 'inherit'],
      detached: true,
      env: { PATH: process.env.PATH, HOME: cwd },
    });
    // A terminal's Ctrl-C reaches the whole group.
    const signal = (name: NodeJS.Signals) => process.kill(-(child.pid as number), name);
    let out = '';
    child.stdout.on('data', (chunk) => {
      const before = out;
      out += chunk;
      if (before.includes('up') || !out.includes('up')) return;
      signal('SIGINT');
      if (program.outlives) setTimeout(() => signal('SIGKILL'), 500);
    });
    const exitCode = await new Promise<number | null>((done) =>
      child.on('close', (code, signal) => done(signal === 'SIGINT' ? 130 : code)),
    );
    return { out, made: await readFile(join(cwd, 'made.txt'), 'utf8'), exitCode };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

for (const [name, program] of Object.entries(programs)) {
  test(`no-COI Stop: ${name}`, async ({ page }) => {
    test.setTimeout(60_000);
    const file = program.file ?? 'main.cjs';
    const node = await onNode(program);
    await page.goto('/no-coi-harness.html');
    const rifty = await page.evaluate(
      async ({ root, file, source }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        const project = sandbox.project({ root: '/app' });
        await project.fs.writeFile(file, source);
        await project.fs.writeFile('src/kept.txt', 'by the host');
        const run = project.run(`node ${file}`);
        const up = new Promise<void>((done) => {
          let text = '';
          run.onOutput(({ chunk }: { chunk: string }) => {
            text += chunk;
            if (text.includes('up')) done();
          });
        });
        await Promise.race([up, run.completion]);
        const from = performance.now();
        const stopped = await run.stop();
        const ms = performance.now() - from;
        // The next command has the files, and the port again.
        const next = await project.run(
          `cat made.txt src/kept.txt && node -e "const s=require('node:http').createServer().listen(4581,()=>{console.log(' again');s.close()})"`,
        ).completion;
        sandbox.dispose();
        return {
          out: stopped.stdout,
          status: stopped.status,
          exitCode: stopped.exitCode,
          effects: stopped.effects,
          worker: stopped.worker,
          ms,
          next: next.stdout + next.stderr + (next.error?.message ?? ''),
        };
      },
      { root, file, source: program.source },
    );
    expect(rifty).toMatchObject({
      out: node.out,
      status: 'cancelled',
      exitCode: node.exitCode,
      effects: { applied: 'yes', persistence: 'memory' },
      worker: program.replaced ? 'replaced' : 'retained',
      next: `${node.made}by the host again\n`,
    });
    if (!program.replaced) expect(rifty.ms).toBeLessThan(500);
  });
}

// The program hears Ctrl-C and exits with 5: what each line that ran it ends with.
const lines = [
  'node main.cjs',
  'env node main.cjs',
  '(node main.cjs)',
  'node main.cjs && echo next',
  'node main.cjs | cat',
  "sh -c 'node main.cjs'",
  "sh -c 'exec node main.cjs'",
  'echo x | xargs node main.cjs',
  'npm run dev',
  'npx tool',
  'npx options',
];
const LISTENS = `process.on('SIGINT', () => setTimeout(() => process.exit(5), 20));
setInterval(() => {}, 1000); console.error('up');`;
const OPTIONS = "#!/usr/bin/env -S node --no-warnings\nimport('../../main.cjs');\n";
const PACKAGE = JSON.stringify({
  name: 'app',
  version: '1.0.0',
  scripts: { dev: 'node main.cjs' },
});

/** Its status, as `$?` of the shell that ran it under Ctrl-C. */
async function lineInBash(line: string): Promise<number | null> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-stop-line-'));
  try {
    await writeFile(join(cwd, 'main.cjs'), `#!/usr/bin/env node\n${LISTENS}`, { mode: 0o755 });
    await writeFile(join(cwd, 'package.json'), PACKAGE);
    await mkdir(join(cwd, 'node_modules/.bin'), { recursive: true });
    await symlink('../../main.cjs', join(cwd, 'node_modules/.bin/tool'));
    await writeFile(join(cwd, 'node_modules/.bin/options'), OPTIONS, { mode: 0o755 });
    const child = spawn('bash', ['-c', line], {
      cwd,
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: true,
      env: { PATH: process.env.PATH, HOME: cwd },
    });
    child.stderr.on('data', (chunk) => {
      if (String(chunk).includes('up')) process.kill(-(child.pid as number), 'SIGINT');
    });
    return await new Promise((done) =>
      child.on('close', (code, signal) => done(signal === 'SIGINT' ? 130 : code)),
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

test('no-COI Stop: a line ends with the status of what ended it, as in bash', async ({ page }) => {
  test.setTimeout(120_000);
  const bash = await Promise.all(lines.map(async (line) => [line, await lineInBash(line)]));
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, lines, source, manifest, options }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile('main.cjs', source);
      await project.fs.writeFile('package.json', manifest);
      await project.fs.writeFile(
        'node_modules/.bin/tool',
        "#!/usr/bin/env node\nimport('../../main.cjs');\n",
      );
      await project.fs.writeFile('node_modules/.bin/options', options);
      const ends: [string, number | null][] = [];
      for (const line of lines) {
        const run = project.run(line);
        run.onOutput(({ chunk }: { chunk: string }) => {
          if (chunk.includes('up')) void run.stop();
        });
        const { status, exitCode, stderr } = await run.completion;
        ends.push([status === 'cancelled' ? line : `${line}: ${status} ${stderr}`, exitCode]);
      }
      sandbox.dispose();
      return ends;
    },
    { root, lines, source: LISTENS, manifest: PACKAGE, options: OPTIONS },
  );
  expect(rifty).toEqual(bash);
});

test('no-COI Stop: a thread stuck in a loop loses its own writes, not the project', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    const project = sandbox.project({ root: '/app' });
    await project.fs.writeFile('src/kept.txt', 'by the host');
    // Its first command: the host has no image of the files from the Worker yet.
    const run = project.run(
      `node -e "require('fs').writeFileSync('made.txt','x');console.log('up');for(;;);"`,
    );
    await new Promise<void>((done) => run.onOutput(() => done()));
    const { status, worker, effects } = await run.stop();
    const kept = await project.fs.readFile('src/kept.txt', 'utf8');
    const made = await project.fs.readFile('made.txt').then(
      () => 'kept',
      (error: { code?: string }) => error.code,
    );
    sandbox.dispose();
    return { status, worker, applied: effects.applied, kept, made };
  }, root);
  expect(result).toEqual({
    status: 'cancelled',
    worker: 'replaced',
    applied: 'unknown',
    kept: 'by the host',
    made: 'ENOENT',
  });
});

test("no-COI Stop: the page's own server outlives a command and holds none", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    const project = sandbox.project({ root: '/app' });
    await project.fs.writeFile(
      'exit.cjs',
      `require('node:http').createServer().listen(4581, () => process.exit(2));`,
    );
    await project.fs.writeFile(
      'server.cjs',
      `require('node:http').createServer().listen(4581, () => console.log('up'));`,
    );
    await project.fs.writeFile(
      'ask.cjs',
      `require('node:http').get('http://127.0.0.1:4582', (r) => r.pipe(process.stdout)).on('error', (e) => console.log(e.code));`,
    );
    // Ends while its port is still being bound, and with a request open.
    await project.fs.writeFile(
      'early.cjs',
      `const http = require('node:http'); http.createServer(() => {}).listen(4583);
http.createServer().on('error', () => {}).listen(4583); process.exit(6);`,
    );
    await project.fs.writeFile(
      'again.cjs',
      `const s = require('node:http').createServer().listen(4583, () => { console.log('up'); s.close(); });`,
    );
    await project.fs.writeFile(
      'answering.cjs',
      `const http = process.getBuiltinModule('http'); http.createServer(() => process.exit(4)).listen(4583, () => http.get('http://127.0.0.1:4583').on('error', () => {}));`,
    );
    await project.fs.writeFile(
      'ported.cjs',
      `const { port1, port2 } = new MessageChannel(); port2.postMessage('got');
port1.on('message', (text) => { console.log(text); new MessageChannel().port1.close(); process.exit(0); });`,
    );
    await project.fs.writeFile(
      'closed.cjs',
      `const { port1, port2 } = new MessageChannel();
port2.on('close', () => console.log('after its exit'));
port1.close(() => { console.log('closed'); process.exit(3); });`,
    );
    await sandbox.runtime.eval(
      `require('node:http').createServer((q, s) => s.end('the page')).listen(4582)`,
    );
    const command = async (line: string, stop = false) => {
      const run = project.run(line);
      if (stop) run.onOutput(() => void run.stop());
      const end = await run.completion;
      return [end.exitCode, end.worker, end.stdout, ...(end.stderr.match(/no-coi\.\w+/) ?? [])];
    };
    const ends = [
      await command('node ask.cjs'),
      await command('node exit.cjs'),
      await command(
        `node -e "require('node:http').createServer().listen(4581, () => process.exit(3))"`,
      ),
      await command('node server.cjs', true),
      await command('node early.cjs; node again.cjs'),
      await command('node ask.cjs'),
      await command('node answering.cjs'),
      await command('node again.cjs'),
      // A port's listener held the process its `exit()` ended.
      await command('node ported.cjs; node again.cjs'),
      await command('node closed.cjs; node again.cjs'),
      // Declared: the open request could still call into the second program (Node: 'up').
      await command('node answering.cjs; node again.cjs'),
    ];
    sandbox.dispose();
    return ends;
  }, root);
  expect(result).toEqual([
    [0, 'retained', 'the page'],
    [2, 'retained', ''],
    [3, 'retained', ''],
    [130, 'retained', 'up\n'],
    [0, 'retained', 'up\n'],
    [0, 'retained', 'the page'],
    [4, 'replaced', ''],
    [0, 'retained', 'up\n'],
    [0, 'retained', 'got\nup\n'],
    [0, 'retained', 'closed\nup\n'],
    [1, 'replaced', '', 'no-coi.nodeAfterLiveExit'],
  ]);
});

test('no-COI Stop: a program that is still loading never starts in the next one', async ({
  page,
}) => {
  test.setTimeout(60_000);
  // `--help` waits for its text's chunk: held until the program is stopped.
  let release = (): void => {};
  const stopped = new Promise<void>((done) => {
    release = done;
  });
  const loading = new Promise<void>((asked) => {
    void page.route(/node-cli-info\/text/, async (route) => {
      asked();
      await stopped;
      await route.continue().catch(() => {}); // its Worker is gone
    });
  });
  await page.goto('/no-coi-harness.html');
  await page.exposeFunction('chunkAsked', () => loading);
  await page.exposeFunction('releaseChunk', () => release());
  const result = await page.evaluate(async (root) => {
    const { chunkAsked, releaseChunk } = window as unknown as Record<string, () => Promise<void>>;
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { persistence: 'ephemeral' },
      toolchain: {
        // From sources: there the text's chunk is a file of the name routed above.
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts?source`,
      },
    });
    const project = sandbox.project({ root: '/app' });
    await project.fs.writeFile('kept.txt', 'kept');
    const run = project.run('node --help');
    await chunkAsked?.();
    const first = await run.stop();
    const next = project.run(
      `cat kept.txt && node -e "setTimeout(() => console.log(' next'), 1500)"`,
    );
    await releaseChunk?.();
    const second = await next.completion;
    sandbox.dispose();
    return [first, second].map((end) => [end.exitCode, end.worker, end.stdout, end.stderr]);
  }, root);
  expect(result).toEqual([
    [130, 'replaced', '', ''],
    [0, 'retained', 'kept next\n', ''],
  ]);
});

/** A server on a path and one on a port; `up` in the turn of `listen`: rifty still binds the port. */
const PATH_AND_PORT = `const net = require('node:net');
net.createServer((c) => c.end('hi')).listen('app.sock');
net.createServer().listen(4584);
console.log('up'); if (process.argv[2] === 'exit') process.exit(3);`;
/** What the next program finds: the path's file, who answers there, whether both can be taken. */
const AFTER = `const net = require('node:net');
const port = () => { const s = net.createServer().on('error', (e) => console.log('port ' + e.code)).listen(4584, () => { console.log('port free'); s.close(); }); };
console.log('entry ' + require('node:fs').existsSync('app.sock'));
net.connect('app.sock').on('connect', () => { console.log('connected'); process.exit(); }).on('error', (e) => {
  console.log('connect ' + e.code);
  net.createServer().on('error', (e) => { console.log('listen ' + e.code); port(); }).listen('app.sock', () => process.exit(9));
});`;

test('no-COI Stop: a path and a port are left as Node leaves them', async ({ page }) => {
  test.setTimeout(60_000);
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-stop-'));
  const node: string[] = [];
  try {
    await writeFile(join(cwd, 'serve.cjs'), PATH_AND_PORT);
    await writeFile(join(cwd, 'after.cjs'), AFTER);
    const run = (args: readonly string[], stop = false) =>
      new Promise<string>((done) => {
        const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
        let out = '';
        child.stdout.on('data', (chunk) => {
          out += chunk;
          if (stop) child.kill('SIGINT');
        });
        child.on('close', (code) => done(`${out}${code ?? 130}`));
      });
    for (const end of ['stop', 'exit']) {
      await rm(join(cwd, 'app.sock'), { force: true });
      node.push(await run(['serve.cjs', end], end === 'stop'), await run(['after.cjs']));
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  expect(node[1]).toBe('entry true\nconnect ECONNREFUSED\nlisten EADDRINUSE\nport free\n0');
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, serve, after }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile('serve.cjs', serve);
      await project.fs.writeFile('after.cjs', after);
      const seen: string[] = [];
      const workers: string[] = [];
      for (const end of ['stop', 'exit']) {
        await project.run('rm -f app.sock').completion;
        for (const line of [`node serve.cjs ${end}`, 'node after.cjs']) {
          const run = project.run(line);
          if (line.endsWith('stop')) run.onOutput(() => void run.stop());
          const { stdout, exitCode, worker } = await run.completion;
          seen.push(`${stdout}${exitCode}`);
          workers.push(worker);
        }
      }
      sandbox.dispose();
      return { seen, workers };
    },
    { root, serve: PATH_AND_PORT, after: AFTER },
  );
  expect(rifty).toEqual({ seen: node, workers: node.map(() => 'retained') });
});

test('no-COI Stop: npm run dev with Vite, an edit, Stop, npm run dev again', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, lock }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile(
        'package.json',
        JSON.stringify({
          name: 'no-coi-dev-hmr',
          private: true,
          type: 'module',
          scripts: { dev: 'vite --port 4582 --strictPort' },
          devDependencies: { vite: '7.3.6' },
        }),
      );
      if (lock !== undefined) await project.fs.writeFile('package-lock.json', lock);
      await project.fs.writeFile('index.html', '<script type="module" src="/main.js"></script>');
      // A plugin that writes, as a route generator does: nobody saved this file but the program.
      await project.fs.writeFile(
        'vite.config.js',
        `import fs from 'node:fs';
export default { plugins: [{ name: 'gen', configureServer() { fs.appendFileSync('/app/routes.gen.js', 'export {};'); } }] };`,
      );
      const installed = await project.run('npm install').completion;
      if (installed.exitCode !== 0) throw new Error(installed.stderr);
      const dev = async () => {
        const run = project.run('npm run dev');
        const ready = new Promise<void>((done) => {
          let text = '';
          run.onOutput(({ chunk }: { chunk: string }) => {
            text += chunk;
            if (text.includes('Local:')) done();
          });
        });
        await Promise.race([ready, run.completion]);
        const from = performance.now();
        const { status, exitCode, effects, worker, stdout, stderr } = await run.stop();
        const ms = performance.now() - from;
        return { status, exitCode, effects, worker, stdout, stderr, ms };
      };
      const first = await dev();
      const second = await dev();
      const generated = await project.fs
        .readFile('routes.gen.js', 'utf8')
        .catch((error: Error) => error.message);
      sandbox.dispose();
      return { first, second, generated };
    },
    { root, lock: registryLock('nocoi-vite-7.3.6-dev') },
  );
  const stopped = { status: 'cancelled', exitCode: 130, effects: { applied: 'yes' } };
  expect(result).toMatchObject({
    first: stopped,
    second: stopped,
    generated: 'export {};export {};',
  });
});

// Stop is a terminal's Ctrl-C: SIGINT to the command's whole group, each process with its own
// listeners — a child its parent does not signal too.
const GROUP_CHILD = `process.on('SIGINT', () => { console.log('child: SIGINT'); require('node:fs').writeFileSync('cleanup.txt', 'by the child'); process.exit(5); });
setInterval(() => {}, 1000); console.log('child up');`;
const GROUP_PARENT = `const c = require('node:child_process').spawn('node', ['child.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code) => { console.log('parent: child exit ' + code); process.exitCode = code; });`;
/** Its child's `sh` gives its place to a program: one process, which ends as that does. */
const GROUP_REPLACED = (child: string) =>
  `const c = require('node:child_process').spawn('sh', ['-c', 'exec node ${child}'], { stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {});
c.on('exit', (code, signal) => { console.log('sh ' + code + ' ' + signal); process.exitCode = code ?? 8; });`;
/** Starts its child again unless it is stopping: it hears Stop before it sees the child end. */
const GROUP_SUPERVISOR = `const { spawn } = require('node:child_process'); let stopping = false; let starts = 0;
const start = () => { starts += 1; const c = spawn('node', ['plain.cjs'], { stdio: 'inherit' });
  c.on('exit', (code, signal) => { if (stopping) return console.log('stopped ' + signal); console.log('crashed ' + signal); if (starts < 3) start(); }); return c; };
const c = start(); process.on('SIGINT', () => { stopping = true; c.kill('SIGINT'); });`;
const PLAIN_CHILD = `setInterval(() => {}, 1000); console.log('child up');`;
/** Its child is in a group of its own: it finishes. */
const GROUP_DETACHING = `const c = require('node:child_process').spawn('node', ['finishes.cjs'], { stdio: 'inherit', detached: true });
process.on('SIGINT', () => console.log('parent: SIGINT'));
c.on('exit', (code) => { process.exitCode = code; });`;
const FINISHES = `setTimeout(() => { require('node:fs').writeFileSync('cleanup.txt', 'finished'); process.exit(6); }, 300); console.log('child up');`;
/** Its listener starts a child to clean up, which came after Stop. */
const GROUP_CLEANING = `const { spawn } = require('node:child_process');
spawn('node', ['plain.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => spawn('node', ['finishes.cjs'], { stdio: 'inherit' }).on('exit', (code) => { process.exitCode = code; }));`;
/** Its child waits, as it does, for one started `detached`: that is in a group of its own and finishes. */
const GROUP_GRAND = (child: string, detached: boolean) =>
  `const c = require('node:child_process').spawn('node', ['${child}'], { stdio: 'inherit', detached: ${detached} });
process.on('SIGINT', () => {}); c.on('exit', (code, signal) => console.log('${child} ' + code + ' ' + signal));`;
/** Its child hears `signal` while its own listener still works, not after it. */
const BUSY_PARENT = (signal: string, ms: number) =>
  `const fs = require('node:fs'); let done; const c = require('node:child_process').spawn('node', ['busy-child.cjs'], { stdio: 'inherit' });
process.on('${signal}', () => { done = Date.now() + ${ms}; while (Date.now() < done); });
c.on('exit', (code) => { console.log('child ' + code + ', heard before its parent was done: ' + (Number(fs.readFileSync('heard-at', 'utf8')) < done)); });`;
const BUSY_CHILD = `for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { const at = Date.now(); require('node:fs').writeFileSync('heard-at', String(at)); process.exit(4); });
setInterval(() => {}, 1000); console.log('child up');`;
/** Its listener's jobs run in Node's order. */
const OWN_LISTENER = `process.on('SIGINT', () => {
  const ran = []; Promise.resolve().then(() => ran.push('promise')); process.nextTick(() => ran.push('tick'));
  setTimeout(() => { console.log(ran.join()); process.exit(5); }, 0);
});
setInterval(() => {}, 1000); console.log('up');`;

/** Node under a terminal's Ctrl-C `after` ms past the first `at` on its stdout; status as a shell's `$?`. */
async function ctrlCOnNode(
  files: Readonly<Record<string, string>>,
  entry: string,
  at: string,
  after = 0,
): Promise<{ stdout: string; stderr: string; exitCode: number | null; cleanup: string | null }> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-stop-group-'));
  try {
    for (const [name, source] of Object.entries(files)) await writeFile(join(cwd, name), source);
    const child = spawn(process.execPath, [entry], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
      env: { PATH: process.env.PATH, HOME: cwd },
    });
    const ctrlC = () => process.kill(-(child.pid as number), 'SIGINT');
    let stdout = '';
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdout.on('data', (chunk) => {
      const before = stdout;
      stdout += chunk;
      if (before.includes(at) || !stdout.includes(at)) return;
      if (after === 0) ctrlC();
      else setTimeout(ctrlC, after);
    });
    const exitCode = await new Promise<number | null>((done) =>
      child.on('close', (code, signal) => done(signal === 'SIGINT' ? 130 : code)),
    );
    const cleanup = await readFile(join(cwd, 'cleanup.txt'), 'utf8').catch(() => null);
    return { stdout, stderr, exitCode, cleanup };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** Its sorted lines, status, and the cleanup file. */
async function groupOnNode(files: Readonly<Record<string, string>>, entry: string, at: string) {
  const { stdout, exitCode, cleanup } = await ctrlCOnNode(files, entry, at);
  return { lines: stdout.trim().split('\n').sort(), exitCode, cleanup };
}

test('no-COI Stop: a child its parent waits for hears it, as in Node', async ({ page }) => {
  test.setTimeout(60_000);
  const files = {
    'child.cjs': GROUP_CHILD,
    'parent.cjs': GROUP_PARENT,
    'own.cjs': OWN_LISTENER,
    'supervisor.cjs': GROUP_SUPERVISOR,
    'plain.cjs': PLAIN_CHILD,
    'detaching.cjs': GROUP_DETACHING,
    'finishes.cjs': FINISHES,
    'cleaning.cjs': GROUP_CLEANING,
    'replaced.cjs': GROUP_REPLACED('child.cjs'),
    'replaced-plain.cjs': GROUP_REPLACED('plain.cjs'),
    'grand.cjs': GROUP_GRAND('middle.cjs', false),
    'middle.cjs': GROUP_GRAND('finishes.cjs', true),
    'busy.cjs': BUSY_PARENT('SIGINT', 500),
    'busy-child.cjs': BUSY_CHILD,
  };
  const entries: ReadonlyArray<readonly [string, string]> = [
    ['parent', 'child up'],
    ['own', 'up'],
    ['supervisor', 'child up'],
    ['detaching', 'child up'],
    ['cleaning', 'child up'],
    ['replaced', 'child up'],
    ['replaced-plain', 'child up'],
    ['grand', 'child up'],
    ['busy', 'child up'],
  ];
  const node: Record<string, Awaited<ReturnType<typeof groupOnNode>>> = {};
  for (const [name, at] of entries) node[name] = await groupOnNode(files, `${name}.cjs`, at);
  expect(node.parent).toEqual({
    lines: ['child up', 'child: SIGINT', 'parent: SIGINT', 'parent: child exit 5'],
    exitCode: 5,
    cleanup: 'by the child',
  });
  expect(node.own).toMatchObject({ lines: ['tick,promise', 'up'], exitCode: 5 });
  expect(node.supervisor?.lines).toEqual(['child up', 'stopped SIGINT']);
  expect(node.detaching).toMatchObject({ exitCode: 6, cleanup: 'finished' });
  expect(node.cleaning).toMatchObject({ exitCode: 6, cleanup: 'finished' });
  expect(node.replaced).toEqual({
    lines: ['child up', 'child: SIGINT', 'sh 5 null'],
    exitCode: 5,
    cleanup: 'by the child',
  });
  expect(node['replaced-plain']).toMatchObject({
    lines: ['child up', 'sh null SIGINT'],
    exitCode: 8,
  });
  expect(node.grand).toEqual({
    lines: ['child up', 'finishes.cjs 6 null', 'middle.cjs 0 null'],
    exitCode: 0,
    cleanup: 'finished',
  });
  expect(node.busy).toEqual({
    lines: ['child 4, heard before its parent was done: true', 'child up'],
    exitCode: 0,
    cleanup: null,
  });
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, files, entries }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      for (const [name, source] of Object.entries(files)) await project.fs.writeFile(name, source);
      const ends: Record<string, unknown> = {};
      for (const [name, at] of entries) {
        const run = project.run(`node ${name}.cjs`);
        let text = '';
        run.onOutput(({ chunk }: { chunk: string }) => {
          const before = text;
          text += chunk;
          if (!before.includes(at) && text.includes(at)) void run.stop();
        });
        const { status, exitCode, stdout } = await run.completion;
        const cleanup = await project.fs.readFile('cleanup.txt', 'utf8').catch(() => null);
        await project.fs.rm('cleanup.txt', { force: true });
        ends[name] = { status, lines: stdout.trim().split('\n').sort(), exitCode, cleanup };
      }
      sandbox.dispose();
      return ends;
    },
    { root, files, entries },
  );
  const { busy, grand, ...rest } = rifty;
  const { busy: _, grand: __, ...nodeRest } = node;
  expect(rest).toEqual(
    Object.fromEntries(
      Object.entries(nodeRest).map(([name, end]) => [name, { status: 'cancelled', ...end }]),
    ),
  );
  // Both declared: compat process.md, "Handler dispatch and exit status in no-COI project commands
  // and runBin". Stop reaches a `detached` grandchild (backlog kernel/no-coi-detached-outlives-parent).
  expect.soft(grand, 'declared detached grandchild: changed? compat process.md').toEqual({
    status: 'cancelled',
    lines: ['child up', 'finishes.cjs null SIGINT', 'middle.cjs 0 null'],
    exitCode: 0,
    cleanup: null,
  });
  // The child of a parent whose SIGINT listener still works hears it once that is done.
  // Red: rifty has changed; as Node now, its sentence there and this row go.
  expect.soft(busy, 'declared busy: changed? compat process.md').toEqual({
    status: 'cancelled',
    lines: ['child 4, heard before its parent was done: false', 'child up'],
    exitCode: 0,
    cleanup: null,
  });
});

/** Hears all three, then ends. */
const TIMED_CHILD = `let heard = 0;
for (const signal of ['SIGTERM', 'SIGCONT', 'SIGHUP']) process.on(signal, () => {
  console.log(signal);
  if (signal === 'SIGCONT') require('node:fs').writeFileSync('continued', '');
  if (++heard === 3) process.exit(0);
});
setInterval(() => {}, 1000); console.log('up');`;
/** At SIGTERM it gives `timeout`'s SIGCONT up to a second to reach the child, then signals it itself. */
const TIMED_PARENT = `const c = require('node:child_process').spawn('node', ['timed-child.cjs'], { stdio: 'inherit' });
process.on('SIGTERM', () => {
  const end = Date.now() + 1000;
  while (Date.now() < end && !require('node:fs').existsSync('continued'));
  c.kill('SIGHUP');
});`;

test('no-COI timeout: its signals reach a child at once and in order, as in Node', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const files = {
    'timed-child.cjs': TIMED_CHILD,
    'timed-parent.cjs': TIMED_PARENT,
    'busy.cjs': BUSY_PARENT('SIGTERM', 1000),
    'busy-child.cjs': BUSY_CHILD,
    'replaced.cjs': GROUP_REPLACED('busy-child.cjs'),
  };
  const lines = ['timed-parent.cjs', 'busy.cjs', 'replaced.cjs'];
  const onNode = async (entry: string) => {
    const cwd = await mkdtemp(join(tmpdir(), 'rifty-timeout-'));
    try {
      for (const [name, source] of Object.entries(files)) await writeFile(join(cwd, name), source);
      const child = spawn('timeout', ['3', process.execPath, entry], {
        cwd,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      const exitCode = await new Promise<number | null>((done) => child.on('close', done));
      return { exitCode, stdout };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  };
  const node = await Promise.all(lines.map(onNode));
  const expected = [
    { exitCode: 124, stdout: 'up\nSIGTERM\nSIGCONT\nSIGHUP\n' },
    { exitCode: 124, stdout: 'child up\nchild 4, heard before its parent was done: true\n' },
    { exitCode: 124, stdout: 'child up\nsh 4 null\n' },
  ];
  // `timeout` sends SIGTERM, then SIGCONT, at once: the system hands Node both, in 1 run of 25 the
  // second first. SIGHUP is always the last.
  const inOrder = (out: string) => out.replace('SIGCONT\nSIGTERM\n', 'SIGTERM\nSIGCONT\n');
  expect(node.map((end) => ({ ...end, stdout: inOrder(end.stdout) }))).toEqual(expected);
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, files, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      for (const [name, source] of Object.entries(files)) await project.fs.writeFile(name, source);
      const ends = [];
      for (const entry of lines) {
        const { exitCode, stdout } = await project.run(`timeout 3 node ${entry}`).completion;
        ends.push({ exitCode, stdout });
      }
      sandbox.dispose();
      return ends;
    },
    { root, files, lines },
  );
  expect(rifty).toEqual(expected);
});

// What Stop's order keeps (B13, review round 7 of #2160): the listener sends first, a throw in it is
// the program's, and what was due before Stop came runs before the listener.
const R7_BUSY = (ms: number) => `{ const end = Date.now() + ${ms}; while (Date.now() < end); }`;
const R7_CP = `const cp = require('node:child_process');`;
const R7_LATER = 'setTimeout(() => process.exit(3), 300)';
/** At the child's `go` it says `up`, then works 800 ms. */
const R7_UP = `let b = false; const busy = (d) => { if (b || !String(d).includes('go')) return; b = true; console.log('up'); ${R7_BUSY(800)} console.log('work done'); };`;
const R7_FILES: Readonly<Record<string, string>> = {
  'plain.cjs': PLAIN_CHILD,
  'by-pid.cjs': `const c = require('node:child_process').spawn('node', ['plain.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => process.kill(c.pid, 'SIGINT')); c.on('exit', (code, s) => console.log('exit ' + code + ' ' + s));`,
  'by-pid-await.cjs': `const c = require('node:child_process').spawn('node', ['plain.cjs'], { stdio: 'inherit' });
process.on('SIGINT', async () => { await 0; await 0; console.log('sent ' + process.kill(c.pid, 'SIGINT')); }); c.on('exit', (code, s) => console.log('exit ' + code + ' ' + s));`,
  'by-pid-tick.cjs': `const c = require('node:child_process').spawn('node', ['plain.cjs'], { stdio: 'inherit' });
process.on('SIGINT', () => process.nextTick(() => console.log('sent ' + process.kill(c.pid, 'SIGINT')))); c.on('exit', (code, s) => console.log('exit ' + code + ' ' + s));`,
  'supervisor-await.cjs': `const { spawn } = require('node:child_process'); let stopping = false; let starts = 0;
const start = () => { starts += 1; spawn('node', ['plain.cjs'], { stdio: 'inherit' }).on('exit', (code, signal) => { if (stopping) return console.log('stopped ' + signal); console.log('crashed ' + signal); if (starts < 2) start(); else process.exit(7); }); };
start(); process.on('SIGINT', async () => { for (let i = 0; i < 20; i++) await 0; stopping = true; });`,
  'throws.cjs': `process.on('SIGINT', () => { process.nextTick(() => process.exit(0)); throw new Error('boom'); }); setInterval(() => {}, 1000); console.log('up');`,
  'timer.cjs': `process.on('SIGINT', () => { console.log('int'); process.exit(3); }); setTimeout(() => console.log('timer'), 10); console.log('up'); ${R7_BUSY(700)}`,
  'ended.cjs': `${R7_CP} ${R7_UP} const c = cp.spawn('node', ['ends.cjs']); c.stdout.on('data', busy); c.on('exit', (code, s) => console.log('child exit ' + code + ' ' + s)); process.on('SIGINT', () => { console.log('int'); ${R7_LATER}; });`,
  'ends.cjs': `console.log('go'); setTimeout(() => process.exit(6), 80);`,
  'data.cjs': `${R7_CP} ${R7_UP} const c = cp.spawn('node', ['says.cjs']); c.stdout.on('data', (d) => { if (String(d).includes('go')) busy(d); else console.log('data ' + String(d).trim()); }); process.on('SIGINT', () => { console.log('int'); ${R7_LATER}; });`,
  'says.cjs': `process.on('SIGINT', () => {}); console.log('go'); setTimeout(() => console.log('late'), 80); setTimeout(() => process.exit(), 4000);`,
  'ipc.cjs': `${R7_CP} ${R7_UP} const c = cp.fork('sends.cjs'); c.on('message', (m) => { if (m === 'go') busy(m); else console.log('message ' + m); }); process.on('SIGINT', () => { console.log('int'); ${R7_LATER}; });`,
  'sends.cjs': `process.on('SIGINT', () => {}); process.send('go'); setTimeout(() => process.send('late'), 80); setTimeout(() => process.exit(), 4000);`,
};
/** Each is stopped 300 ms after its `at`. */
const R7_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ['by-pid', 'child up'],
  ['by-pid-await', 'child up'],
  ['by-pid-tick', 'child up'],
  ['supervisor-await', 'child up'],
  ['throws', 'up'],
  ['timer', 'up'],
  ['ended', 'up'],
  ['data', 'up'],
  ['ipc', 'up'],
];

test('no-COI Stop: the listener first, then what it left to its children, as in Node', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const node: Record<string, unknown> = {};
  for (const [name, at] of R7_ENTRIES) {
    const { stdout, stderr, exitCode } = await ctrlCOnNode(R7_FILES, `${name}.cjs`, at, 300);
    node[name] = { stdout, exitCode, error: /Error: .*/.exec(stderr)?.[0] ?? null };
  }
  expect(node).toEqual({
    'by-pid': { stdout: 'child up\nexit null SIGINT\n', exitCode: 0, error: null },
    'by-pid-await': {
      stdout: 'child up\nsent true\nexit null SIGINT\n',
      exitCode: 0,
      error: null,
    },
    'by-pid-tick': {
      stdout: 'child up\nsent true\nexit null SIGINT\n',
      exitCode: 0,
      error: null,
    },
    'supervisor-await': { stdout: 'child up\nstopped SIGINT\n', exitCode: 0, error: null },
    throws: { stdout: 'up\n', exitCode: 1, error: 'Error: boom' },
    timer: { stdout: 'up\ntimer\nint\n', exitCode: 3, error: null },
    ended: { stdout: 'up\nwork done\nchild exit 6 null\nint\n', exitCode: 3, error: null },
    data: { stdout: 'up\nwork done\ndata late\nint\n', exitCode: 3, error: null },
    ipc: { stdout: 'up\nwork done\nmessage late\nint\n', exitCode: 3, error: null },
  });
  await page.goto('/no-coi-harness.html');
  const rifty = await page.evaluate(
    async ({ root, files, entries }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      for (const [name, source] of Object.entries(files)) await project.fs.writeFile(name, source);
      const ends: Record<string, unknown> = {};
      for (const [name, at] of entries) {
        const run = project.run(`node ${name}.cjs`);
        let text = '';
        run.onOutput(({ chunk, stream }: { chunk: string; stream: string }) => {
          if (stream !== 'stdout') return;
          const before = text;
          text += chunk;
          if (!before.includes(at) && text.includes(at)) setTimeout(() => void run.stop(), 300);
        });
        const { status, exitCode, stdout, stderr } = await run.completion;
        ends[name] = { status, stdout, exitCode, error: /Error: .*/.exec(stderr)?.[0] ?? null };
      }
      sandbox.dispose();
      return ends;
    },
    { root, files: R7_FILES, entries: R7_ENTRIES },
  );
  expect(rifty).toEqual(
    Object.fromEntries(
      Object.entries(node).map(([name, end]) => [
        name,
        { status: 'cancelled', ...(end as object) },
      ]),
    ),
  );
});

/** Its async listener throws while a child, with no listener, dies of Stop; `waits` is due by then. */
const REJECTS = (waits: string, busy: number) =>
  `const cp = require('node:child_process'); const c = cp.spawn('node', ['plain.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] });
c.on('exit', () => console.log('child exit')); c.stdout.once('data', () => { const up = () => { console.log('up'); ${R7_BUSY(busy)} }; ${waits} });
process.on('SIGINT', async () => { console.log('int'); await 0; await 0; throw new Error('boom'); });
process.on('exit', (code) => console.log('exit ' + code));`;
const REJECTS_OTHER = (then: string) =>
  `const o = cp.spawn('node', ['${then}.cjs'], { stdio: ['ignore', 'pipe', 'inherit'] }); o.stdout.on('data', (d) => { if (String(d).includes('go')) up(); else console.log('other ' + String(d).trim()); }); o.on('exit', () => console.log('other exit'));`;
const REJECTS_FILES: Readonly<Record<string, string>> = {
  'plain.cjs': PLAIN_CHILD,
  'ends.cjs': R7_FILES['ends.cjs'] as string,
  'says.cjs': R7_FILES['says.cjs'] as string,
  'idle.cjs': REJECTS('up();', 0),
  'timer.cjs': REJECTS("setTimeout(() => console.log('timer'), 10); up();", 300),
  'output.cjs': REJECTS(REJECTS_OTHER('says'), 300),
  'end.cjs': REJECTS(REJECTS_OTHER('ends'), 300),
};

test('no-COI Stop: a listener that rejects ends the program before it sees its child end, as in Node', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const names = ['idle', 'timer', 'output', 'end'];
  // What the program still did once its listener had begun: a busy one can hear of its child before.
  const since = (stdout: string) => stdout.slice(stdout.indexOf('int\n'));
  const node: Record<string, unknown> = {};
  for (const name of names) {
    const end = await ctrlCOnNode(REJECTS_FILES, `${name}.cjs`, 'up', 150);
    const error = /Error: .*/.exec(end.stderr)?.[0] ?? null;
    node[name] = { since: since(end.stdout), exitCode: end.exitCode, error };
  }
  const died = { since: 'int\nexit 1\n', exitCode: 1, error: 'Error: boom' };
  expect(node).toEqual(Object.fromEntries(names.map((name) => [name, died])));
  await page.goto('/no-coi-harness.html');
  const ends = await page.evaluate(
    async ({ root, files, names }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      for (const [name, source] of Object.entries(files)) await project.fs.writeFile(name, source);
      const ends = [];
      for (const name of names) {
        const run = project.run(`node ${name}.cjs`);
        let text = '';
        run.onOutput(({ chunk, stream }: { chunk: string; stream: string }) => {
          if (stream !== 'stdout') return;
          const before = text;
          text += chunk;
          if (!before.includes('up') && text.includes('up')) setTimeout(() => void run.stop(), 150);
        });
        const { exitCode, stdout, stderr } = await run.completion;
        ends.push({ name, stdout, exitCode, error: /Error: .*/.exec(stderr)?.[0] ?? null });
      }
      sandbox.dispose();
      return ends;
    },
    { root, files: REJECTS_FILES, names },
  );
  expect(
    Object.fromEntries(
      ends.map(({ name, stdout, ...end }) => [name, { since: since(stdout), ...end }]),
    ),
  ).toEqual(node);
});

/** `act` at the end of `depth` immediates, each in the one before. */
const IMMEDIATES = (depth: number, act: string): string =>
  depth === 0 ? act : `setImmediate(() => { ${IMMEDIATES(depth - 1, act)} });`;
const CHAIN_SUPERVISOR = (listener: string) => `const { spawn } = require('node:child_process');
const log = require('node:fs').createWriteStream('log.txt'); let stopping = false; let starts = 0;
const start = () => { starts += 1; spawn('node', [starts === 1 ? 'plain.cjs' : 'quick.cjs'], { stdio: 'inherit' }).on('exit', () => {
  if (stopping) return console.log('stopped'); console.log('started again'); start(); }); };
const stop = () => { stopping = true; }; start(); process.on('SIGINT', ${listener});`;
const CHAIN_CHILD = `const c = require('node:child_process').spawn('node', ['plain.cjs'], { stdio: 'inherit' });
c.on('exit', () => console.log('child exit'));`;
const CHAIN_KILL = (depth: number) => `${CHAIN_CHILD}
process.on('SIGINT', async () => { await 0; ${IMMEDIATES(depth, "try { console.log('kill ' + process.kill(c.pid, 'SIGINT')); } catch (e) { console.log(e.code); }")} });`;
const CHAIN_REJECT = (depth: number) => `${CHAIN_CHILD}
process.on('SIGINT', () => { ${IMMEDIATES(depth, "Promise.reject(new Error('boom'));")} });`;

/**
 * Declared (compat process.md, "Handler dispatch and exit status in no-COI project commands and
 * runBin"; backlog kernel/no-coi-child-death-is-an-event): Stop's children wait a count of loop turns.
 * `last`: the longest chain that is Node's. `over`: one more, where the program sees its child end
 * first. Node v24.16.0 gives `last`'s lines for both, but for a race of its own: `over` in 0 to 2 runs
 * of 20. Red in `over`: rifty has changed; as Node now, its sentence there and this test go.
 */
test('no-COI Stop: declared chain: work longer than the count sees the child end first', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const rows = [
    ['flag last', CHAIN_SUPERVISOR(`() => { ${IMMEDIATES(3, 'stop();')} }`), 'stopped'],
    [
      'flag over',
      CHAIN_SUPERVISOR(`() => { ${IMMEDIATES(4, 'stop();')} }`),
      'started again\nstopped',
    ],
    ['kill last', CHAIN_KILL(2), 'kill true\nchild exit'],
    ['kill over', CHAIN_KILL(3), 'child exit\nESRCH'],
    ['reject last', CHAIN_REJECT(2), ''],
    ['reject over', CHAIN_REJECT(3), 'child exit'],
    [
      'log over',
      CHAIN_SUPERVISOR(
        "async () => { for (let i = 0; i < 3; i++) await new Promise((r) => log.write('closing', r)); log.end(stop); }",
      ),
      'started again\nstopped',
    ],
  ] as const;
  await page.goto('/no-coi-harness.html');
  const ends = await page.evaluate(
    async ({ root, child, rows }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      const project = sandbox.project({ root: '/app' });
      await project.fs.writeFile('plain.cjs', child);
      await project.fs.writeFile('quick.cjs', '');
      const ends: Record<string, string> = {};
      for (const [name, source] of rows) {
        await project.fs.writeFile('program.cjs', source);
        const run = project.run('node program.cjs');
        let text = '';
        run.onOutput(({ chunk }: { chunk: string }) => {
          const before = text;
          text += chunk;
          if (!before.includes('child up') && text.includes('child up')) void run.stop();
        });
        ends[name] = (await run.completion).stdout.replace('child up', '').trim();
      }
      sandbox.dispose();
      return ends;
    },
    { root, child: PLAIN_CHILD, rows },
  );
  expect(ends).toEqual(Object.fromEntries(rows.map(([name, , out]) => [name, out])));
});
