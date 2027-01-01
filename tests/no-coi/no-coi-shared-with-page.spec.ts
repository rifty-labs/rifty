// What a no-COI command shares one realm with: the embedder's page, and the jobs of a program that has ended. In Node
// each is a process of its own. The rows pin what differs (compat process.md), beside live Node.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

interface Run {
  /** The page's code, by `runtime.eval`, before the command. */
  readonly evaluated?: string;
  readonly files: Record<string, string>;
  readonly file: string;
  /** Once it printed `up`: a request to the page's server, and a Stop. */
  readonly asks?: true;
  readonly stops?: true;
  /** A file to read after it. */
  readonly reads?: string;
}
interface Seen {
  readonly exitCode: number | null;
  readonly worker: string;
  readonly text?: string;
  /** What came first, the end of the command or of the answer it ran beside. */
  readonly order: string[];
}

function run(page: Page, given: Run): Promise<Seen> {
  return page.evaluate(
    async ({ root, evaluated, files, file, asks, stops, reads }) => {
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
        const told = new Promise<string>((resolve) =>
          sandbox.runtime.on(
            (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
              for (const { port, previewUrl } of event.ports ?? [])
                if (port === 4592) resolve(previewUrl);
            },
          ),
        );
        if (evaluated !== undefined) {
          const result = await sandbox.runtime.eval(evaluated);
          if (!result.ok) throw new Error(result.error?.message);
        }
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        const base = asks ? await told : '';
        const order: string[] = [];
        const command = project.run(`node ${file}`);
        if (asks || stops)
          await new Promise<void>((up) =>
            command.onOutput(({ chunk }: { chunk: string }) => {
              if (chunk.includes('up')) up();
            }),
          );
        const answer = asks && fetch(base);
        // Its head is in: the answer is open.
        const body =
          answer &&
          (await answer).text().then(
            () => order.push('answer'),
            () => {},
          );
        const { exitCode, worker } = await (stops ? command.stop() : command.completion);
        order.push('command');
        if (!stops) await body;
        return {
          exitCode,
          worker,
          order,
          ...(reads ? { text: await project.fs.readFile(reads, 'utf8') } : {}),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), ...given },
  );
}

/** Answers its head at once, its end a second later. */
const SERVER = `require('node:http').createServer((q, s) => { s.write('head'); setTimeout(() => s.end(), 1000); }).listen(4592); void 0`;
const SHORT = "console.log('up'); setTimeout(() => {}, 100);";
const SERVES = "console.log('up'); setInterval(() => {}, 1000);";

test("declared, no-COI: an answer of the page's server holds the command it was begun beside", async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  expect(
    await run(page, {
      evaluated: SERVER,
      files: { 'main.cjs': SHORT },
      file: 'main.cjs',
      asks: true,
    }),
  ).toEqual({ exitCode: 0, worker: 'retained', order: ['answer', 'command'] }); // Node: the command first
});

test("declared, no-COI: a Stop beside an open answer of the page's server replaces the Worker", async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  expect(
    await run(page, {
      evaluated: SERVER,
      files: { 'main.cjs': SERVES },
      file: 'main.cjs',
      asks: true,
      stops: true,
    }),
  ).toEqual({ exitCode: 130, worker: 'replaced', order: ['command'] });
});

/** What Node leaves of `data.json` and its status. */
function inNode(files: Record<string, string>, file: string) {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-shared-with-page-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const { status } = spawnSync(process.execPath, [file], { cwd: dir });
    return { exitCode: status, text: readFileSync(join(dir, 'data.json'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const WRITES = "require('node:fs').writeFileSync('data.json', 'changed')";
for (const [name, source, exitCode] of [
  [
    'a test registered before the file throws',
    `require('node:test')('writes', () => ${WRITES}); throw new Error('load failed');`,
    7,
  ],
  [
    'a test registered before a module that is missing',
    `require('node:test')('writes', () => ${WRITES}); require('./missing.js');`,
    7,
  ],
  [
    'a promise job queued before the file throws',
    `Promise.resolve().then(() => ${WRITES}); throw new Error('load failed');`,
    1,
  ],
  [
    'a promise job queued before exit()',
    `Promise.resolve().then(() => ${WRITES}); process.exit(3);`,
    3,
  ],
] as const)
  test(`declared, no-COI: ${name} still runs, and its file is saved`, async ({ page }) => {
    const files = { 'data.json': 'original', 'main.cjs': source };
    expect(inNode(files, 'main.cjs')).toEqual({ exitCode, text: 'original' });
    await page.goto('/no-coi-harness.html');
    const seen = await run(page, { files, file: 'main.cjs', reads: 'data.json' });
    expect({ exitCode: seen.exitCode, text: seen.text }).toEqual({ exitCode, text: 'changed' });
  });

/** Open before the command, which ends 200 ms in; each would be over in about 900 ms. */
const GOES_ON_BY = {
  'a chain of timers':
    "let n = 0; const go = () => { if (++n === 9) return s.end('|'); setTimeout(go, 100); }; go();",
  'a chain of immediates':
    "const until = Date.now() + 900; const go = () => (Date.now() < until ? setImmediate(go) : s.end('|')); go();",
  "a socket's data":
    "const c = net.connect(echo.address().port, () => c.write('x')); c.on('data', () => { c.destroy(); s.end('|'); });",
  'WebAssembly.compile':
    "const until = Date.now() + 900; const go = () => WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(() => (Date.now() < until ? setTimeout(go, 5) : s.end('|'))); go();",
  "an unref'd timer": "setTimeout(() => s.end('|'), 900).unref();",
};
const FORCED = {
  'a Stop': `${SERVES} setTimeout(() => console.log('stop me'), 200);`,
  'exit()': `${SERVES} setTimeout(() => process.exit(3), 200);`,
  'a throw': `${SERVES} setTimeout(() => { throw new Error('x'); }, 200);`,
};
/** The answer once the command is over, and whether the page still serves. */
function openBefore(page: Page, answer: string, sources: Record<string, string>) {
  return page.evaluate(
    async ({ root, evaluated, sources }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const seen: Record<string, string> = {};
      for (const [how, source] of Object.entries(sources)) {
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
            sandbox.runtime.on(
              (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                for (const { port, previewUrl } of event.ports ?? [])
                  if (port === 4592) resolve(previewUrl);
              },
            ),
          );
          const result = await sandbox.runtime.eval(evaluated);
          if (!result.ok) throw new Error(result.error?.message);
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('main.cjs', source);
          const base = await told;
          // Its head is in: the answer is open.
          const answer = await fetch(`${base}answer`);
          let text = '';
          void answer.text().then(
            (whole) => {
              text = whole;
            },
            () => {},
          );
          const command = project.run('node main.cjs');
          if (how === 'a Stop')
            await new Promise<void>((ready) =>
              command.onOutput(({ chunk }: { chunk: string }) => {
                if (chunk.includes('stop me')) ready();
              }),
            );
          const { worker } = await (how === 'a Stop' ? command.stop() : command.completion);
          for (let n = 0; n < 30 && text === ''; n++) await sleep(100); // three times what it takes
          const serves = await (await fetch(`${base}alive`)).text();
          seen[how] = `${worker}, ${text === '' ? 'never ends' : text}, ${serves}`;
        } finally {
          sandbox.dispose();
        }
      }
      return seen;
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      evaluated: `const net = require('node:net'); const echo = net.createServer((c) => c.on('data', (d) => setTimeout(() => c.write(d), 900).unref())).listen(0);
require('node:http').createServer((q, s) => { if (q.url.endsWith('/alive')) return void s.end('serves'); s.write('head'); ${answer} }).listen(4592); void 0`,
      sources,
    },
  );
}
for (const [by, answer] of Object.entries(GOES_ON_BY)) {
  const whole = by === "an unref'd timer";
  const sources = by === "a socket's data" ? { 'its own end': SHORT, ...FORCED } : FORCED;
  test(`${whole ? '' : 'declared, '}no-COI: an answer open before a command goes on by ${by}: a forced end of the command ${whole ? 'leaves it whole' : 'cuts it in silence'}`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    expect(await openBefore(page, answer, sources)).toEqual(
      Object.fromEntries(
        Object.keys(sources).map((how) => [
          how,
          `retained, ${whole ? 'head|' : 'never ends'}, serves`, // Node: whole
        ]),
      ),
    );
  });
}

const LISTENS = "process.on('SIGINT', () => { process.exitCode = 9; }); void 0";
test('declared, no-COI: a SIGINT listener of the page takes the Stop of a command that has none', async ({
  page,
}) => {
  const child = spawn(process.execPath, ['-e', SHORT.replace('100', '400')]);
  child.stdout.on('data', () => child.kill('SIGINT'));
  expect(await new Promise((done) => child.on('exit', (_, signal) => done(signal)))).toBe('SIGINT'); // 130
  await page.goto('/no-coi-harness.html');
  const ends = { 'main.cjs': SHORT.replace('100', '400') };
  expect(
    await run(page, { evaluated: LISTENS, files: ends, file: 'main.cjs', stops: true }),
  ).toEqual({ exitCode: 9, worker: 'retained', order: ['command'] });
  expect(
    await run(page, {
      evaluated: LISTENS,
      files: { 'main.cjs': SERVES },
      file: 'main.cjs',
      stops: true,
    }),
  ).toEqual({ exitCode: null, worker: 'replaced', order: ['command'] });
});
