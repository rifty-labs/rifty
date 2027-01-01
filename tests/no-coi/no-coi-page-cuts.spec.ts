// B12: what a command's end takes beside an open answer of the page (ADR-0748 §3). The page's work it leaves; work
// that carries no owner may be the answer's, so cutting it costs the Worker: an answer never hangs beside a Worker
// that stays.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

interface Seen {
  readonly exitCode: number | null;
  readonly worker: string;
  /** The answer begun beside the command, `over`: to its end. */
  readonly text: string;
  readonly over: boolean;
  /** It was over before the command was. */
  readonly waited: boolean;
}

/** One command after another, a request of the page beside each; a replaced Worker is followed by a new sandbox. */
function beside(page: Page, evaluated: string, sources: readonly string[]): Promise<Seen[]> {
  return page.evaluate(
    async ({ root, evaluated, sources }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const open = async () => {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        const told = new Promise<string>((resolve) =>
          sandbox.runtime.on(
            (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
              for (const { port, previewUrl } of event.ports ?? [])
                if (port === 4591) resolve(previewUrl);
            },
          ),
        );
        const result = await sandbox.runtime.eval(evaluated);
        if (!result.ok) throw new Error(result.error?.message);
        return { sandbox, base: await told };
      };
      const seen: Seen[] = [];
      let now = await open();
      try {
        for (const source of sources) {
          const { sandbox, base } = now;
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('main.cjs', `console.log('up'); ${source}`);
          const run = project.run('node main.cjs');
          await new Promise<void>((up) =>
            run.onOutput(({ chunk }: { chunk: string }) => {
              if (chunk.includes('up')) up();
            }),
          );
          let text = '';
          let over = false;
          void fetch(base)
            .then(async ({ body }) => {
              const reader = body!.pipeThrough(new TextDecoderStream()).getReader();
              for (let read = await reader.read(); !read.done; read = await reader.read())
                text += read.value;
              over = true;
            })
            .catch(() => {});
          const { exitCode, worker } = await run.completion;
          const waited = over;
          for (let n = 0; n < 150 && !over && worker === 'retained'; n++) await sleep(20);
          seen.push({ exitCode, worker, text, over, waited });
          if (worker === 'retained') continue;
          sandbox.dispose();
          now = await open();
        }
      } finally {
        now.sandbox.dispose();
      }
      return seen;
    },
    { root: process.cwd().replaceAll('\\', '/'), evaluated, sources },
  );
}
const serving = (answer: string): string =>
  `const http = require('node:http'); http.createServer((q, s) => { ${answer} }).listen(4591); void 0`;

// The chunks are made by the page's timer and written in no frame: the steps of a write run on beside an end.
for (const step of [2, 10, 25, 60])
  test(`no-COI: an answer piped through web streams, ${step} ms a chunk, is whole beside 20 commands that end of themselves`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/no-coi-harness.html');
    const seen = await beside(
      page,
      serving(`let n = 0; new ReadableStream({ start(c) { const t = setInterval(() => { if (++n * ${step} > 400) { clearInterval(t); c.close(); } else c.enqueue('x'); }, ${step}); } })
.pipeTo(new WritableStream({ write(c) { s.write(c); }, close() { s.end('|'); } }));`),
      Array.from({ length: 20 }, (_, n) => `setTimeout(() => {}, ${20 + n});`),
    );
    expect(
      seen.filter(
        ({ exitCode, worker, text, waited }) =>
          exitCode !== 0 || worker !== 'retained' || waited || !/^x+\|$/.test(text),
      ),
    ).toEqual([]);
    expect(seen).toHaveLength(20);
  });

/** The answer goes on by a timer a `MessagePort` armed: no frame tells whose it is. */
const byPort = (step: string): string =>
  serving(`s.write('h'); const { port1, port2 } = new MessageChannel();
port2.onmessage = () => { port2.close(); ${step} }; port1.postMessage(0);`);

// At each phase of that timer: due before the end, in its last turns (the `exit` listener takes its time), after it.
for (const [how, exitCode, end] of [
  ['exits', 3, 'process.exit(3)'],
  ['throws', 1, "throw new Error('x')"],
] as const)
  test(`no-COI: the page answers over a MessagePort, a command beside it ${how}: the Worker goes with the answer at every phase`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.goto('/no-coi-harness.html');
    const seen = await beside(
      page,
      byPort(
        "let n = 0; const go = () => { if (++n === 14) return void s.end('|'); s.write('x'); setTimeout(go, 40); }; setTimeout(go, 40);",
      ),
      Array.from(
        { length: 14 },
        (_, n) =>
          `process.on('exit', () => { const until = Date.now() + 45; while (Date.now() < until); }); setInterval(() => {}, 1000); setTimeout(() => { ${end}; }, ${200 + n * 3});`,
      ),
    );
    expect(seen.map(({ exitCode, worker }) => ({ exitCode, worker }))).toEqual(
      Array(14).fill({ exitCode, worker: 'replaced' }),
    );
  });

// Declared (compat process.md): on main the command waited for the answer.
test("no-COI: the page's answer goes on by an unref'd timer of no known owner: the own end of a command beside it costs the Worker", async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await beside(page, byPort("setTimeout(() => s.end('|'), 600).unref();"), [
    'setTimeout(() => {}, 100);',
  ]);
  expect(seen).toEqual([
    { exitCode: 0, worker: 'replaced', text: 'h', over: false, waited: false },
  ]);
});

/** The page opens a server beside each command, then asks it after the command's end. */
const opens = (how: string): string => `const http = require('node:http'); let second;
http.createServer((q, s) => {
  s.write('h'); const up = () => { s.write('u'); setTimeout(() => http.get({ port: second.address()?.port, agent: false }, (r) => { r.resume(); r.on('end', () => { second.close(); s.end('|'); }); }).on('error', (e) => s.end(e.code)), 500); };
  const open = () => { second = http.createServer((q, s) => s.end('ok')).listen(0, up); };
  ${how}
}).listen(4591); void 0`;
const ENDS = [
  'setTimeout(() => {}, 200);',
  'setInterval(() => {}, 1000); setTimeout(() => process.exit(3), 200);',
  "setInterval(() => {}, 1000); setTimeout(() => { throw new Error('x'); }, 200);",
];

test('no-COI: a server the page opens beside a command neither holds it nor goes with it', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await beside(page, opens('open();'), ENDS);
  expect(seen).toEqual(
    [0, 3, 1].map((exitCode) => ({
      exitCode,
      worker: 'retained',
      text: 'hu|',
      over: true,
      waited: false,
    })),
  );
});

// As on main: a server that a `MessagePort` told the page to open is nobody's, and a command's `exit()` takes it; no
// answer is open, so the Worker stays (declared: docs/backlog/runtime-js/no-coi-page-owner-rest.md).
test('no-COI: a server the page opened from a MessagePort goes with a command that exits beside it', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const seen = await beside(
    page,
    `const http = require('node:http'); let port;
http.createServer((q, s) => {
  if (port) return void http.get({ port, agent: false }, (r) => r.pipe(s)).on('error', (e) => s.end(e.code));
  const { port1, port2 } = new MessageChannel();
  port2.onmessage = () => { port2.close(); const second = http.createServer((q, s) => s.end('ok')).listen(0, () => { port = second.address().port; }); };
  port1.postMessage(0); s.end('asked');
}).listen(4591); void 0`,
    [ENDS[1]!, ENDS[0]!],
  );
  expect(seen.map(({ worker, text }) => `${worker} ${text}`)).toEqual([
    'retained asked',
    'retained ECONNREFUSED',
  ]);
});
