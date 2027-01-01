// An answer of the embedder's page (`sandbox.runtime.eval`) that is open before a no-COI project command and ends when it is
// asked to: what is left of it by the moment and the kind of the command's end. RUNS runs a cell (default 15), LANES browser
// contexts at once (default 5). Then the same answers in Node, the server and the command as two processes, once each.
// For `../no-coi-page-and-command-share-one-process.md`. From the repository root, after `pnpm install` and
// `pnpm exec playwright install chromium`, about 6 minutes:
//   cp docs/backlog/distribution/reference/no-coi-page-and-command-stop-moment.probe.ts tests/no-coi/stop-moment.spec.ts
//   pnpm test:no-coi stop-moment; rm tests/no-coi/stop-moment.spec.ts
// Prints a line for each outcome of a cell, `<cell> | <n>/<runs> <outcome>`; `node/` cells are of Node.
// Run so from a clean clone on 2027-01-01, main 93c2a836ff, Chromium, Node v24.16.0, 15 runs a cell: the tables of the entries.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { test } from './fixtures/test.ts';

const RUNS = Number(process.env.RUNS ?? 15);
const LANES = Number(process.env.LANES ?? 5);

/** The page's server: `/finish` asks an open answer to end. `answer` sends the head itself. */
const server = (answer: string, port: number) => `const net = require('node:net');
const peers = []; const parked = []; let asked = false;
const echo = net.createServer((c) => peers.push(c)).listen(0);
const http = require('node:http').createServer((q, s) => {
  if (q.url.endsWith('/finish')) {
    asked = true;
    for (const c of peers) c.write('x');
    for (const p of parked) p.end('|');
    return void s.end('serves');
  }
  ${answer}
}).listen(${port}, () => console.log('port ' + http.address().port)); void 0`;
const ANSWERS = {
  'setTimeout-chain':
    "s.write('head'); const go = () => (asked ? s.end('|') : setTimeout(go, 50)); go();",
  'setImmediate-chain':
    "s.write('head'); const go = () => (asked ? s.end('|') : setImmediate(go)); go();",
  'net-socket':
    "const c = net.connect(echo.address().port, () => s.write('head')); c.on('data', () => { c.destroy(); s.end('|'); });",
  'unref-setInterval':
    "s.write('head'); const t = setInterval(() => { if (asked) { clearInterval(t); s.end('|'); } }, 50).unref();",
};
/** Nothing ends it but the request. Node only: in Chromium `beside` is a row of the spec, `before` is `before/next-request` of the matrix. */
const PARKED = "s.write('head'); parked.push(s);";

const OWN = "console.log('up'); setTimeout(() => {}, 200);";
const RUNS_ON = "console.log('up'); setInterval(() => {}, 1000);";
/** Each 200 ms after `up`. */
const EXIT = `${RUNS_ON} setTimeout(() => process.exit(3), 200);`;
const THROW = `${RUNS_ON} setTimeout(() => { throw new Error('x'); }, 200);`;
const TICK = `${RUNS_ON} setTimeout(() => process.nextTick(() => { throw new Error('x'); }), 200);`;

interface Cell {
  id: string;
  evaluated: string;
  source: string;
  /** A Stop, so many ms after the page heard `up`. */
  stopAfter?: number;
}

function cell(page: Page, given: Cell): Promise<string> {
  return page.evaluate(
    async ({ root, evaluated, source, stopAfter }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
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
        const result = await sandbox.runtime.eval(evaluated);
        if (!result.ok) throw new Error(result.error?.message);
        const project = sandbox.project({ root: '/app' });
        await project.fs.writeFile('main.cjs', source);
        const base = await told;
        let answer = '';
        const response = await fetch(`${base}answer`); // Its head is in.
        void response.text().then(
          (text) => {
            answer = text === 'head|' ? 'whole' : `"${text}"`;
          },
          () => {
            answer = 'cut';
          },
        );
        const command = project.run('node main.cjs');
        const up = new Promise<void>((done) =>
          command.onOutput(({ chunk }: { chunk: string }) => {
            if (chunk.includes('up')) done();
          }),
        );
        if (stopAfter !== undefined) {
          await up;
          if (stopAfter > 0) await sleep(stopAfter);
        }
        const { exitCode, worker } = await (stopAfter === undefined
          ? command.completion
          : command.stop());
        const finish = await fetch(`${base}finish`).then(
          async (response) => `${response.status}${response.ok ? ` ${await response.text()}` : ''}`,
          String,
        );
        // `open`: no end 1.5 s after `/finish`.
        for (let n = 0; n < 15 && answer === ''; n++) await sleep(100);
        return `exit ${exitCode}, Worker ${worker}, answer ${answer || 'open'}, server ${finish}`;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), ...given },
  );
}

const cells: Cell[] = Object.entries(ANSWERS).flatMap(([by, answer]) => {
  const evaluated = server(answer, 4592);
  const held = by.endsWith('-chain'); // Its own end would wait for the answer.
  return [
    ...[0, 1, 5, 20, 200].map((ms) => ({
      id: `${by}/stop-${ms}`,
      evaluated,
      source: RUNS_ON,
      stopAfter: ms,
    })),
    ...(held ? [] : [{ id: `${by}/own`, evaluated, source: OWN }]),
    { id: `${by}/exit`, evaluated, source: EXIT },
    { id: `${by}/throw`, evaluated, source: THROW },
    { id: `${by}/tick`, evaluated, source: TICK },
  ];
});

/** The server and the command as two processes of Node; `beside`: the answer is opened once the command printed `up`. */
async function inNode(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-stop-moment-'));
  const heard = (child: ReturnType<typeof spawn>, word: string) =>
    new Promise<string>((done) => {
      let out = '';
      child.stdout!.on('data', (chunk) => {
        out += chunk;
        if (out.includes(word)) done(out);
      });
    });
  const gone = (child: ReturnType<typeof spawn>) =>
    new Promise<string>((done) => child.on('exit', (code, signal) => done(String(signal ?? code))));
  try {
    for (const [by, answer] of Object.entries({ parked: PARKED, ...ANSWERS }))
      for (const when of ['before', 'beside'])
        for (const [end, source] of Object.entries({
          own: OWN,
          stop: RUNS_ON,
          exit: EXIT,
          throw: THROW,
          tick: TICK,
        })) {
          writeFileSync(join(dir, 'server.cjs'), server(answer, 0));
          const page = spawn(process.execPath, [join(dir, 'server.cjs')]);
          const pageGone = gone(page);
          const port = /port (\d+)/.exec(await heard(page, '\n'))![1];
          const open = async () => {
            const response = await fetch(`http://127.0.0.1:${port}/answer`);
            return { text: response.text().catch(() => 'cut') };
          };
          let opened = when === 'before' ? await open() : undefined;
          const command = spawn(process.execPath, ['-e', source]);
          const commandGone = gone(command);
          await heard(command, 'up');
          opened ??= await open();
          if (end === 'stop') setTimeout(() => command.kill('SIGINT'), 200);
          const status = await commandGone;
          const finish = await (await fetch(`http://127.0.0.1:${port}/finish`)).text();
          const text = await opened.text;
          console.log(
            `node/${when}/${by}/${end} | 1/1 exit ${status}, answer ${text === 'head|' ? 'whole' : text}, server ${finish}`,
          );
          page.kill();
          await pageGone;
        }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('stop moment', async ({ browser, baseURL }) => {
  const seen = new Map<string, Map<string, number>>(cells.map(({ id }) => [id, new Map()]));
  const queue = Array.from({ length: RUNS }, () => cells).flat();
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      const context = await browser.newContext({ baseURL });
      const page = await context.newPage();
      await page.goto('/no-coi-harness.html');
      for (let next = queue.shift(); next; next = queue.shift()) {
        const outcome = await cell(page, next).catch(
          (error) => `probe failed: ${String(error).slice(0, 300)}`,
        );
        const outcomes = seen.get(next.id)!;
        outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + 1);
      }
      await context.close();
    }),
  );
  for (const [id, outcomes] of seen)
    for (const [outcome, n] of outcomes) console.log(`${id} | ${n}/${RUNS} ${outcome}`);
  await inNode();
});
