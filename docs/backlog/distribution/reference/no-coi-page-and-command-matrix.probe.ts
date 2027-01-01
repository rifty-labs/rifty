// What a no-COI project command and the embedder's page (`sandbox.runtime.eval`) do to each other, and what a program's
// jobs write after its end: every cell by its name, RUNS times (default 3), LANES browser contexts at once (default 5).
// For `../no-coi-page-and-command-share-one-process.md` and `../../runtime-js/node-eval-work-queued-at-exit-runs.md`.
// From the repository root, after `pnpm install` and `pnpm exec playwright install chromium`, about 5 minutes (`CELLS=<regexp>` picks cells):
//   cp docs/backlog/distribution/reference/no-coi-page-and-command-matrix.probe.ts tests/no-coi/page-matrix.spec.ts
//   pnpm test:no-coi page-matrix; rm tests/no-coi/page-matrix.spec.ts
// Prints a line for each outcome of a cell, `<cell> | <n>/<runs> <outcome> | <ms from the command's start to its end>`;
// `node/` cells are of Node, without the ms.
// Run so from a clean clone on 2027-01-01, main 93c2a836ff, Chromium, Node v24.16.0, 3 runs a cell: the tables of the entries.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test } from './fixtures/test.ts';

const RUNS = Number(process.env.RUNS ?? 3);
const LANES = Number(process.env.LANES ?? 5);
const CELLS = new RegExp(process.env.CELLS ?? '');

interface Cell {
  id: string;
  evaluated?: string;
  files?: Record<string, string>;
  /** `main.cjs`. */
  source?: string;
  file?: string;
  /** The page's server is asked for its answer before the command, or once the command printed `up`. */
  asks?: 'before' | 'beside';
  /** A Stop 200 ms after `up`, or after the answer's head where that is later. */
  stops?: boolean;
  /** A Stop if it still runs 6 s after `up`. */
  limited?: boolean;
  /** A file read after it. */
  reads?: string;
  /** The command's own end: it may wait for the answer. */
  waits?: boolean;
  /** The answer waits for the request that follows the command. */
  next?: boolean;
}

function cell(page: Page, given: Cell) {
  return page.evaluate(
    async ({ root, c }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sleep = (ms: number) =>
        new Promise<'late'>((done) => setTimeout(() => done('late'), ms));
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const told = new Promise<string>((resolve) =>
          sandbox.runtime.on((event: { ports?: { port: number; previewUrl: string }[] }) => {
            for (const { port, previewUrl } of event.ports ?? [])
              if (port === 4592) resolve(previewUrl);
          }),
        );
        if (c.evaluated !== undefined) {
          const result = await sandbox.runtime.eval(c.evaluated);
          if (!result.ok) throw new Error(result.error?.message);
        }
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries({ ...c.files, 'main.cjs': c.source ?? '' }))
          await project.fs.writeFile(name, text);
        const base = c.asks ? await told : '';
        let answer = '';
        const ask = async () => {
          const response = await fetch(`${base}answer`); // Its head is in.
          void response.text().then(
            (text) => {
              answer = text === 'head|' ? 'whole' : `"${text}"`;
            },
            () => {
              answer = 'cut';
            },
          );
        };
        if (c.asks === 'before') await ask();
        const start = performance.now();
        const command = project.run(`node ${c.file ?? 'main.cjs'}`);
        let out = '';
        const up = new Promise<void>((done) =>
          command.onOutput(({ chunk }: { chunk: string }) => {
            out += chunk;
            if (out.includes('up')) done();
          }),
        );
        if (c.asks === 'beside') {
          await up;
          await ask();
        }
        if (c.stops) {
          await up;
          await sleep(200);
        }
        const first = c.stops
          ? await command.stop()
          : await (c.limited
              ? Promise.race([command.completion, up.then(() => sleep(6000))])
              : command.completion);
        const held = first === 'late';
        const { exitCode, worker } = held ? await command.stop() : first;
        const ms = Math.round(performance.now() - start);
        // A machine so slow that the answer ended by itself before the command did: no cell.
        const early = c.asks === 'before' && answer === 'whole' && !c.waits;
        const serves = () =>
          fetch(`${base}serves`).then(
            async (response) =>
              `${response.status}${response.ok ? ` ${await response.text()}` : ''}`,
            String,
          );
        let server = '';
        if (c.asks) {
          if (c.next) server = await serves();
          // `open`: no end 10 s after the command's.
          for (let n = 0; n < 100 && answer === ''; n++) await sleep(100);
          server ||= await serves();
        }
        const file = c.reads && (await project.fs.readFile(c.reads, 'utf8'));
        return {
          ms,
          outcome: [
            ...(held ? ['held 6 s, then a Stop:'] : []),
            `exit ${exitCode}`,
            `Worker ${worker}`,
            ...(c.asks
              ? [
                  `answer ${early ? 'over before the command' : answer || 'open'}`,
                  `server ${server}`,
                ]
              : []),
            ...(c.reads ? [`${c.reads} ${file}`] : []),
          ].join(', '),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), c: given },
  );
}

/** The page's server: `answer` is what follows an answer's head. */
const server = (answer: string, before = '') => `${before}
require('node:http').createServer((q, s) => {
  if (q.url.endsWith('/serves')) { globalThis.parked?.end('|'); return void s.end('serves'); }
  s.write('head'); ${answer}
}).listen(4592); void 0`;
const RUNS_ON = "console.log('up'); setInterval(() => {}, 1000);";
const ENDS: Record<string, { source: string; stops?: boolean }> = {
  own: { source: "console.log('up'); setTimeout(() => {}, 100);" },
  stop: { source: RUNS_ON, stops: true },
  exit: { source: `${RUNS_ON} setTimeout(() => process.exit(3), 200);` },
  throw: { source: `${RUNS_ON} setTimeout(() => { throw new Error('x'); }, 200);` },
  tick: {
    source: `${RUNS_ON} setTimeout(() => process.nextTick(() => { throw new Error('x'); }), 200);`,
  },
};
/** A second server of the page; its timer holds nothing. */
const SECOND =
  "require('node:http').createServer((q, s) => { setTimeout(() => s.end('x'), 3000).unref(); }).listen(4593);";
const ECHO =
  "const net = require('node:net'); const echo = net.createServer((c) => c.on('data', (d) => setTimeout(() => c.write(d), 3000).unref())).listen(0);";
/** What ends the answer, about 3 s after its head. */
const WAYS: Record<string, [answer: string, before?: string]> = {
  setInterval: [
    "let n = 0; const t = setInterval(() => { if (++n === 30) { clearInterval(t); s.end('|'); } }, 100);",
  ],
  setTimeout: ["setTimeout(() => s.end('|'), 3000);"],
  MessagePort: [
    "const { port1, port2 } = new MessageChannel(); port1.onmessage = () => { port1.close(); s.end('|'); }; setTimeout(() => port2.postMessage(1), 3000).unref();",
  ],
  'fs.watch': [
    "const fs = require('node:fs'); fs.writeFileSync('/tmp/w', '1'); const w = fs.watch('/tmp/w', () => { w.close(); s.end('|'); }); setTimeout(() => fs.writeFileSync('/tmp/w', '2'), 3000).unref();",
  ],
  fetch: ["fetch('http://localhost:4593/').then((r) => r.text()).then(() => s.end('|'));", SECOND],
  'http.get': [
    "require('node:http').get('http://localhost:4593/', (r) => r.resume().on('end', () => s.end('|')));",
    SECOND,
  ],
  child: [
    "require('node:child_process').spawn('node', ['-e', 'setTimeout(() => {}, 3000)']).on('exit', () => s.end('|'));",
  ],
  'WebAssembly.compile-chain': [
    "const until = Date.now() + 3000; const go = () => WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => (Date.now() < until ? go() : s.end('|'))); go();",
  ],
  'setTimeout-chain': [
    "let n = 0; const go = () => { if (++n === 30) return s.end('|'); setTimeout(go, 100); }; go();",
  ],
  'setImmediate-chain': [
    "const until = Date.now() + 3000; const go = () => (Date.now() < until ? setImmediate(go) : s.end('|')); go();",
  ],
  'net-socket': [
    "const c = net.connect(echo.address().port, () => c.write('x')); c.on('data', () => { c.destroy(); s.end('|'); });",
    ECHO,
  ],
  'web-stream': [
    "new ReadableStream({ start(c) { setTimeout(() => { c.enqueue('|'); c.close(); }, 3000).unref(); } }).getReader().read().then(({ value }) => s.end(value));",
  ],
  'unref-setTimeout': ["setTimeout(() => s.end('|'), 3000).unref();"],
  'next-request': ['globalThis.parked = s;'],
};

const LISTENERS: Record<string, string> = {
  none: '',
  'on-exitCode-9': "process.on('SIGINT', () => { process.exitCode = 9; });",
  'once-exitCode-9': "process.once('SIGINT', () => { process.exitCode = 9; });",
  'on-empty': "process.on('SIGINT', () => {});",
  'on-exit-7': "process.on('SIGINT', () => process.exit(7));",
  'on-SIGTERM': "process.on('SIGTERM', () => { process.exitCode = 9; });",
};
const STOPPED: Record<string, string> = {
  'ends-in-600-ms': "console.log('up'); setTimeout(() => {}, 600);",
  'runs-on': RUNS_ON,
};

const W = "require('node:fs').writeFileSync('data.json', 'changed')";
const TEST = `require('node:test')('writes', () => ${W});`;
const JOB = `Promise.resolve().then(() => ${W});`;
const MODULE =
  "import test from 'node:test'; import { writeFileSync } from 'node:fs'; test('writes', () => writeFileSync('data.json', 'changed')); throw new Error('x');";
const again = (form: string) =>
  `const fs = require('node:fs'); const w = () => fs.writeFileSync('data.json', 'changed'); ${form}; process.exit(0);`;
/** `main.cjs`, or `main.mjs`; `data.json` is `original` before it. */
const WRITES: Record<string, string> = {
  'test-throw': `${TEST} throw new Error('x');`,
  'test-throw-module': MODULE,
  'test-throw-module-await-behind': `${MODULE} await null;`,
  'test-missing-module': `${TEST} require('./missing.js');`,
  'test-broken-module': `${TEST} require('./broken.js');`,
  'test-exit': `${TEST} process.exit(3);`,
  'job-throw': `${JOB} throw new Error('x');`,
  'job-exit': `${JOB} process.exit(3);`,
  'job-throw-in-timer': `setTimeout(() => { ${JOB} throw new Error('x'); }, 5);`,
  'job-exit-in-timer': `setTimeout(() => { ${JOB} process.exit(3); }, 5);`,
  'job-of-exit-listener': `process.on('exit', () => { ${JOB} }); Promise.resolve().then(() => process.exit(3));`,
  'again-loop': again(
    'Promise.resolve().then(() => { for (;;) { try { w(); return; } catch {} } })',
  ),
  'again-await-loop': again(
    '(async () => { await null; for (;;) { try { w(); return; } catch { await null; } } })()',
  ),
  'again-catch': again('const save = () => Promise.resolve().then(w).catch(save); save()'),
  'again-fs-promises': again(
    "const save = () => fs.promises.writeFile('data.json', 'changed').catch(save); Promise.resolve().then(save)",
  ),
  'again-nextTick': again(
    'const save = () => { try { w(); } catch { process.nextTick(save); } }; Promise.resolve().then(save)',
  ),
  'again-timer': again(
    'const save = () => { try { w(); } catch { setTimeout(save, 10); } }; Promise.resolve().then(save)',
  ),
  'again-three-times': again(
    '(async () => { await null; for (let i = 0; i < 3; i++) { try { w(); return; } catch { await null; } } })()',
  ),
};
const written = (name: string, source: string) => {
  const file = name.includes('-module-') || name === 'test-throw-module' ? 'main.mjs' : 'main.cjs';
  return {
    file,
    files: { 'data.json': 'original', 'broken.js': 'module.exports = ;', [file]: source },
  };
};

const KEPT = "require('node:fs').writeFileSync('kept.txt', 'kept');";
const cells: Cell[] = [
  {
    id: 'beside/never-ends/own',
    asks: 'beside',
    limited: true,
    evaluated: server(''),
    source: ENDS.own!.source,
  },
  ...Object.entries(ENDS).map(([end, e]) => ({
    id: `beside/setTimeout-1500/${end}`,
    asks: 'beside' as const,
    evaluated: server("setTimeout(() => s.end('|'), 1500);"),
    ...e,
    source: `${KEPT} ${e.source}`,
    reads: 'kept.txt',
  })),
  ...Object.entries(WAYS).flatMap(([way, [answer, before]]) =>
    Object.entries(ENDS).map(([end, e]) => ({
      id: `before/${way}/${end}`,
      asks: 'before' as const,
      evaluated: server(answer, before),
      ...e,
      waits: end === 'own',
      next: way === 'next-request',
    })),
  ),
  ...Object.entries(LISTENERS).flatMap(([listener, code]) =>
    Object.entries(STOPPED).map(([command, source]) => ({
      id: `sigint/${listener}/${command}`,
      evaluated: `${code} void 0`,
      source,
      stops: true,
    })),
  ),
  ...Object.entries(WRITES).map(([name, source]) => {
    const { file, files } = written(name, source);
    return {
      id: `writes/${name}`,
      file,
      files,
      source: files['main.cjs' as keyof typeof files],
      reads: 'data.json',
    };
  }),
].filter(({ id }) => CELLS.test(id));

const seen = new Map<string, { outcomes: Map<string, number>; ms: number[] }>();
function saw(id: string, outcome: string, ms?: number): void {
  const at = seen.get(id) ?? { outcomes: new Map<string, number>(), ms: [] };
  seen.set(id, at);
  at.outcomes.set(outcome, (at.outcomes.get(outcome) ?? 0) + 1);
  if (ms !== undefined) at.ms.push(ms);
}

/** The same programs in Node: the stopped ones with no listener, and what each of `WRITES` leaves. */
async function inNode(): Promise<void> {
  for (const [command, source] of Object.entries(STOPPED)) {
    if (!CELLS.test(`node/sigint/none/${command}`)) continue;
    const child = spawn(process.execPath, ['-e', source]);
    child.stdout.once('data', () => child.kill('SIGINT'));
    saw(
      `node/sigint/none/${command}`,
      await new Promise((done) =>
        child.on('exit', (code, signal) => done(`exit ${signal ?? code}`)),
      ),
    );
  }
  for (const [name, source] of Object.entries(WRITES)) {
    if (!CELLS.test(`node/writes/${name}`)) continue;
    const dir = mkdtempSync(join(tmpdir(), 'rifty-page-matrix-'));
    try {
      const { file, files } = written(name, source);
      for (const [at, text] of Object.entries(files)) writeFileSync(join(dir, at), text);
      const { status } = spawnSync(process.execPath, [file], { cwd: dir });
      const left = readFileSync(join(dir, 'data.json'), 'utf8');
      saw(`node/writes/${name}`, `exit ${status}, data.json ${left}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

test('page matrix', async ({ browser, baseURL }) => {
  for (let n = 0; n < RUNS; n++) await inNode();
  const queue = Array.from({ length: RUNS }, () => cells).flat();
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      await page.goto('/no-coi-harness.html');
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { outcome, ms } = await cell(page, next).catch((error) => ({
          outcome: `probe failed: ${String(error).slice(0, 300)}`,
          ms: undefined,
        }));
        saw(next.id, outcome, ms);
      }
      await context.close();
    }),
  );
  for (const [id, { outcomes, ms }] of seen)
    for (const [outcome, n] of outcomes)
      console.log(
        `${id} | ${n}/${RUNS} ${outcome}${ms.length ? ` | ${Math.min(...ms)}–${Math.max(...ms)}` : ''}`,
      );
});
