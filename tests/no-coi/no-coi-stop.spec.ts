// Stop is Ctrl-C: a program that does not listen for SIGINT ends at once, as in Node, and the
// project's files stay in memory storage, whatever the program was doing.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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

/** The page's server: `/slow` sends its head and a part and waits for `/end`. */
const PAGE = `(q, s) => {
  if (q.url === '/slow') {
    s.writeHead(200, { 'content-type': 'text/plain' });
    s.write('head ');
    return void (globalThis.held ??= []).push(s);
  }
  if (q.url === '/end') for (const r of (globalThis.held ?? []).splice(0)) r.end('tail');
  s.end('page');
}`;
/** Done once the page has written `go`. */
const WAIT = `const fs = require('node:fs'); console.log('up');
const wait = setInterval(() => { if (!fs.existsSync('go')) return; clearInterval(wait); console.log('done'); }, 5);`;
/** The command's own request to that server: nothing else holds it. */
const ASK = `require('node:http').get({ port: process.argv[2], path: '/slow', agent: false }, (r) => {
  let text = ''; console.log('up'); r.on('data', (d) => { text += d; }); r.on('end', () => console.log(text));
});`;
type Which = 'ends' | 'stops' | 'asks';
interface Side {
  /** Of the page's server, with a `/`. */
  readonly base: string;
  /** Its port, for the command. */
  readonly port: number;
  run(line: string): {
    readonly up: Promise<void>;
    readonly completion: Promise<unknown>;
    stop(): Promise<unknown>;
  };
  go(): Promise<unknown>;
}

/** A request to the page's server opened during a command, then the command's end, of itself or by Stop. */
const beside = async ({ base, port, run, go }: Side, which: Which) => {
  const open = async (path: string) => {
    const reader = ((await fetch(base + path)).body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = decoder.decode((await reader.read()).value);
    const rest = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return text;
          text += decoder.decode(value);
        }
      } catch {
        return `${text}failed`;
      }
    })();
    return { rest };
  };
  const command = run(
    {
      ends: 'node wait.cjs',
      stops: `node -e "setInterval(() => {}, 1000); console.log('up')"`,
      asks: `node ask.cjs ${port}`,
    }[which],
  );
  await command.up;
  const asked = await open('slow');
  const ask = (path: string) =>
    fetch(base + path).then(
      (r) => r.text(),
      () => 'failed',
    );
  // The page's answer ends after the command, one held by it never ends; its own ends before.
  const own = which === 'asks' ? await ask('end') : undefined;
  const ended = await (which === 'stops' ? command.stop() : go().then(() => command.completion));
  const end = own ?? (await ask('end'));
  return { ended, end, body: await asked.rest, after: await ask('') };
};

/** In Node the page's server is another process: a terminal's Ctrl-C reaches the command's group only. */
async function besideOnNode(which: Which): Promise<unknown> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-beside-'));
  await writeFile(join(cwd, 'wait.cjs'), WAIT);
  await writeFile(join(cwd, 'ask.cjs'), ASK);
  const server = `require('node:http').createServer(${PAGE}).listen(0, function () { process.stdout.write(String(this.address().port)); })`;
  const page = spawn(process.execPath, ['-e', server], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = Number(await once(page.stdout, 'data'));
    const run: Side['run'] = (line) => {
      const child = spawn(line, {
        cwd,
        shell: true,
        detached: true,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let out = '';
      const up = new Promise<void>((done) =>
        child.stdout.on('data', (chunk) => {
          out += chunk;
          if (out.includes('up')) done();
        }),
      );
      const completion = new Promise<[number | null, string]>((done) =>
        child.on('close', (code, signal) => done([signal === 'SIGINT' ? 130 : code, out])),
      );
      const stop = () => {
        process.kill(-(child.pid as number), 'SIGINT');
        return completion.then(([code]) => code);
      };
      return { up, completion, stop };
    };
    const base = `http://127.0.0.1:${port}/`;
    return await beside({ base, port, run, go: () => writeFile(join(cwd, 'go'), '') }, which);
  } finally {
    page.kill('SIGKILL');
    await rm(cwd, { recursive: true, force: true });
  }
}

for (const which of ['ends', 'stops', 'asks'] as const)
  test(`no-COI Stop: a request open to the page's server, the command ${which}; its Worker stays`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const node = await besideOnNode(which);
    await page.goto('/no-coi-harness.html');
    const step = `rifty: the command ${which} while the page's answer is open`;
    const rifty = await test.step(step, () =>
      page.evaluate(
        async ({ root, which, beside, PAGE, WAIT, ASK }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { persistence: 'ephemeral' },
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          try {
            const project = sandbox.project({ root: '/app' });
            await project.fs.writeFile('wait.cjs', WAIT);
            await project.fs.writeFile('ask.cjs', ASK);
            const port = 4586;
            const told = new Promise<string>((resolve) =>
              sandbox.runtime.on(
                (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                  for (const open of event.ports ?? [])
                    if (open.port === port) resolve(open.previewUrl);
                },
              ),
            );
            // The page's server, from before any command.
            await sandbox.runtime.eval(
              `require('node:http').createServer(${PAGE}).listen(${port}); void 0`,
            );
            const base = await told;
            let worker = '';
            const run = (line: string) => {
              const call = project.run(line);
              let out = '';
              const up = new Promise<void>((done) =>
                call.onOutput(({ chunk }: { chunk: string }) => {
                  out += chunk;
                  if (out.includes('up')) done();
                }),
              );
              type End = { exitCode: number | null; stdout: string; worker: string };
              const completion = call.completion.then((end: End) => {
                worker = end.worker;
                return [end.exitCode, end.stdout];
              });
              const stop = () =>
                call.stop().then((end: End) => {
                  worker = end.worker;
                  return end.exitCode;
                });
              return { up, completion, stop };
            };
            const go = () => project.fs.writeFile('go', '');
            const seen = await new Function(`return ${beside}`)()({ base, port, run, go }, which);
            return { seen, worker };
          } finally {
            sandbox.dispose();
          }
        },
        { root, which, beside: String(beside), PAGE, WAIT, ASK },
      ));
    expect(node).toEqual({
      ended: { ends: [0, 'up\ndone\n'], stops: 130, asks: [0, 'up\nhead tail\n'] }[which],
      end: 'page',
      body: 'head tail',
      after: 'page',
    });
    expect(rifty).toEqual({ seen: node, worker: 'retained' });
  });

/**
 * The page's server: `/s/<where>/<kind>` writes its head, then a timer armed at `where` (`now`, after an
 * `await`, at the request's `'end'`) ends the answer. `/beside/<where>`: the page starts work of its own.
 */
const TIMED = `(q, s) => {
  const [, route, where, kind] = q.url.split('/');
  if (route === 'beside') return void s.end(String(globalThis.beside(where)));
  if (route === 'done') return void s.end(String(globalThis.besideState.done));
  if (route !== 's') return void s.end('page');
  s.writeHead(200, { 'content-type': 'text/plain' });
  s.write('head ');
  const arm = () => {
    if (kind === 'timeout') return void s.setTimeout(600, () => s.end('tail'));
    let n = 0;
    const t = setInterval(() => { if (++n < 6) return void s.write('x'); clearInterval(t); s.end(' tail'); }, 100);
  };
  if (where === 'now') arm();
  else if (where === 'await') (async () => { await null; arm(); })();
  else { q.on('end', arm); q.resume(); }
}`;
/** The page's own work for 8 s: an interval armed `now`, or a timer armed after each `await`. */
const BESIDE = `(where) => {
  const state = globalThis.besideState;
  state.done = false;
  const end = Date.now() + 8000;
  if (where === 'now') {
    const t = setInterval(() => { if (Date.now() < end) return; clearInterval(t); state.done = true; }, 100);
  } else (async () => { while (Date.now() < end) await new Promise((r) => setTimeout(r, 100)); state.done = true; })();
}`;
/** Ends once the page has written `go`, with what holds it then. */
const CLI = `const fs = require('node:fs'); console.log('up');
const wait = setInterval(() => {
  if (!fs.existsSync('go')) return;
  clearInterval(wait);
  setImmediate(() => console.log(JSON.stringify(process.getActiveResourcesInfo().filter((n) => n !== 'PipeWrap' && n !== 'TTYWrap'))));
}, 5);`;
const LINES = {
  cli: 'node cli.cjs',
  stopped: `node -e "setInterval(() => {}, 1000); console.log('up')"`,
};
interface TimedSide {
  /** Of the page's server, with a `/`. */
  readonly base: string;
  run(line: string): {
    readonly up: Promise<void>;
    readonly completion: Promise<unknown>;
    stop(): Promise<unknown>;
  };
  go(): Promise<unknown>;
  /** The page starts work of its own, before the command. */
  beside(where: string): Promise<unknown>;
}
type Timed = { readonly stop: boolean } & ({ readonly path: string } | { readonly beside: string });

/** A command beside the page's server: an answer whose timer is the page's, or the page's own work. */
const timed = async (side: TimedSide, row: Timed, lines: typeof LINES) => {
  const order: string[] = [];
  const { stop } = row;
  if ('beside' in row) await side.beside(row.beside);
  const command = side.run(stop ? lines.stopped : lines.cli);
  await command.up;
  let body = '';
  let rest: Promise<string> = Promise.resolve('');
  if ('path' in row) {
    const reader = (
      (await fetch(side.base + row.path)).body as ReadableStream<Uint8Array>
    ).getReader();
    const decoder = new TextDecoder();
    body = decoder.decode((await reader.read()).value);
    const read = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          body += decoder.decode(value);
        }
      } catch {
        body += 'failed';
      }
      order.push('answer');
      return body;
    })();
    rest = Promise.race([
      read,
      new Promise<string>((r) => setTimeout(() => r(`${body}open`), 5000)),
    ]);
  }
  const ask = (path: string) =>
    fetch(side.base + path).then(
      (r) => r.text(),
      () => 'failed',
    );
  const ended = await (stop ? command.stop() : side.go().then(() => command.completion));
  order.push('command');
  let done: string | undefined;
  let finished: string | undefined;
  if ('beside' in row) {
    done = await ask('done');
    // The page's work goes on to its end.
    for (const until = Date.now() + 15_000; finished !== 'true' && Date.now() < until; )
      finished = await new Promise((r) => setTimeout(r, 200)).then(() => ask('done'));
  }
  return { ended, order, body: await rest, done, finished, after: await ask('') };
};

/** In Node the page's server is another process: a terminal's Ctrl-C reaches the command's group only. */
async function timedOnNode(row: Timed): Promise<unknown> {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-timed-'));
  await writeFile(join(cwd, 'cli.cjs'), CLI);
  const server = `globalThis.besideState = {}; globalThis.beside = ${BESIDE}; require('node:http').createServer(${TIMED}).listen(0, function () { process.stdout.write(String(this.address().port)); })`;
  const page = spawn(process.execPath, ['-e', server], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = Number(await once(page.stdout, 'data'));
    const run: TimedSide['run'] = (line) => {
      const child = spawn(line, {
        cwd,
        shell: true,
        detached: true,
        stdio: ['ignore', 'pipe', 'inherit'],
      });
      let out = '';
      const up = new Promise<void>((done) =>
        child.stdout.on('data', (chunk) => {
          out += chunk;
          if (out.includes('up')) done();
        }),
      );
      const completion = new Promise<[number | null, string]>((done) =>
        child.on('close', (code, signal) => done([signal === 'SIGINT' ? 130 : code, out])),
      );
      const stop = () => {
        process.kill(-(child.pid as number), 'SIGINT');
        return completion.then(([code]) => code);
      };
      return { up, completion, stop };
    };
    const base = `http://127.0.0.1:${port}/`;
    const go = () => writeFile(join(cwd, 'go'), '');
    const beside = (where: string) => fetch(`${base}beside/${where}`).then((r) => r.text());
    return await timed({ base, run, go, beside }, row, LINES);
  } finally {
    page.kill('SIGKILL');
    await rm(cwd, { recursive: true, force: true });
  }
}

const timedRows: [string, Timed][] = [];
for (const where of ['now', 'await', 'end'] as const)
  for (const kind of ['interval', 'timeout'] as const)
    for (const stop of [false, true])
      timedRows.push([
        `${kind === 'interval' ? 'setInterval' : 'res.setTimeout'} ${{ now: 'at once', await: 'after an await', end: "at the request's end" }[where]}, the command ${stop ? 'is stopped' : 'ends'}${kind === 'timeout' && where === 'now' && !stop ? ' (#2157: the answer still ends)' : ''}`,
        { path: `s/${where}/${kind}`, stop },
      ]);
for (const where of ['now', 'await'] as const)
  for (const stop of [false, true])
    timedRows.push([
      `own work, ${where === 'now' ? 'an interval' : 'a timer after each await'}, the command ${stop ? 'is stopped' : 'ends'}`,
      { beside: where, stop },
    ]);

// B12: what the page's server and the page do on beside a command is none of the command's.
for (const [name, row] of timedRows)
  test(`no-COI: beside a command, the page's ${name}; the command waits for none of it, its Worker stays`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const node = await timedOnNode(row);
    await page.goto('/no-coi-harness.html');
    const rifty = await page.evaluate(
      async ({ root, row, timed, TIMED, BESIDE, CLI, LINES }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('cli.cjs', CLI);
          const port = 4587;
          const told = new Promise<string>((resolve) =>
            sandbox.runtime.on(
              (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                for (const open of event.ports ?? [])
                  if (open.port === port) resolve(open.previewUrl);
              },
            ),
          );
          // The page's server, from before any command.
          await sandbox.runtime.eval(
            `globalThis.besideState = {}; globalThis.beside = ${BESIDE}; require('node:http').createServer(${TIMED}).listen(${port}); void 0`,
          );
          const base = await told;
          let worker = '';
          const run = (line: string) => {
            const call = project.run(line);
            let out = '';
            const up = new Promise<void>((done) =>
              call.onOutput(({ chunk }: { chunk: string }) => {
                out += chunk;
                if (out.includes('up')) done();
              }),
            );
            type End = { exitCode: number | null; stdout: string; worker: string };
            const completion = call.completion.then((end: End) => {
              worker = end.worker;
              return [end.exitCode, end.stdout];
            });
            const stop = () =>
              call.stop().then((end: End) => {
                worker = end.worker;
                return end.exitCode;
              });
            return { up, completion, stop };
          };
          const go = () => project.fs.writeFile('go', '');
          // The embedder's code, before the command: an eval waits for it.
          const beside = (where: string) =>
            sandbox.runtime
              .eval(`globalThis.beside('${where}'); void 0`)
              .then((result: { ok: boolean; error?: { message: string } }) => {
                if (!result.ok) throw new Error(result.error?.message);
              });
          const seen = await new Function(`return ${timed}`)()(
            { base, run, go, beside },
            row,
            LINES,
          );
          return { seen, worker };
        } finally {
          sandbox.dispose();
        }
      },
      { root, row, timed: String(timed), TIMED, BESIDE, CLI, LINES },
    );
    const path = 'path' in row ? row.path : '';
    expect(node).toEqual({
      ended: row.stop ? 130 : [0, 'up\n[]\n'],
      order: 'path' in row ? ['command', 'answer'] : ['command'],
      body: path === '' ? '' : path.endsWith('interval') ? 'head xxxxx tail' : 'head tail',
      done: 'beside' in row ? 'false' : undefined,
      finished: 'beside' in row ? 'true' : undefined,
      after: 'page',
    });
    expect(rifty).toEqual({ seen: node, worker: 'retained' });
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
