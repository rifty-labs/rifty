// What a no-COI command shares one realm with: the embedder's page (in Node another process), and the jobs of a program
// that has ended (in Node gone with it). A `declared` row pins what differs, a defect: red = it is gone, or another one. As Node
// (the row's comment, or its live Node)? Expect that, and take the case out of compat process.md / test.md and the backlog.
// A row pins the statuses, the file, the Worker, the answer and the server it compares, nothing else. "What runs a Node
// program did not load (not within the sandbox's startupTimeoutMs)" is no such red: the SDK gave up loading it.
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
  /** An answer of the page's server is opened: before the command, or once it printed `up`, and then the file `go` is
   *  written. It ends when asked to. */
  readonly opens?: 'before' | 'beside';
  /** Asked to only after the command printed `done`, its last work, and the server then answered 100 requests. */
  readonly holds?: true;
  /** A Stop once the command printed `stop me`. */
  readonly stops?: true;
  /** A file to read after it. */
  readonly reads?: string;
}

function run(page: Page, given: Run) {
  return page.evaluate(
    async ({ root, evaluated, files, file, opens, holds, stops, reads }) => {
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
        const base = opens ? await told : '';
        let answer: Promise<string> | undefined;
        let over = false;
        const open = async () => {
          const response = await fetch(`${base}answer`); // Its head is in.
          answer = response
            .text()
            .catch(() => 'cut')
            .finally(() => {
              over = true;
            });
        };
        if (opens === 'before') await open();
        const command = project.run(`node ${file}`);
        let out = '';
        /** Red at once, with the SDK's error, when the command ends without the word. */
        const said = (word: string) =>
          new Promise<void>((resolve, reject) => {
            command.onOutput(({ chunk }: { chunk: string }) => {
              out += chunk;
              if (out.includes(word)) resolve();
            });
            command.completion.then(
              ({ exitCode, error }: { exitCode: number | null; error?: { message: string } }) =>
                reject(
                  new Error(
                    `no "${word}", the command ended: ${error?.message ?? `exit ${exitCode}`}`,
                  ),
                ),
              reject,
            );
          });
        const done = stops || holds ? said(stops ? 'stop me' : 'done') : undefined;
        if (opens === 'beside') {
          await said('up');
          await open();
          await project.fs.writeFile('go', '');
        }
        /** What the page's server answers; what the preview does once it is gone. */
        const asks = async (path: string) => {
          const response = await fetch(base + path);
          return `${response.status} ${response.ok ? await response.text() : ''}`.trim();
        };
        /** So many of its answers, each a turn of its loop, that what is alive would be over; no clock, for a slow machine. */
        const turns = async (until: () => boolean) => {
          for (let n = 0; n < 100 && !until(); n++) {
            const server = await asks('ping');
            if (server !== '200 serves') throw new Error(`the page's server: ${server}`);
          }
        };
        let held: boolean | undefined;
        let server: string | undefined;
        if (holds) {
          await done;
          let ended = false;
          void command.completion.then(() => {
            ended = true;
          });
          await turns(() => ended);
          held = !ended;
          server = await asks('finish');
        }
        if (stops) await done;
        const { exitCode, worker, status, error } = await (stops
          ? command.stop()
          : command.completion);
        // `failed` has no exit status to compare. The SDK's error says why.
        if (status === 'failed') throw new Error(`the command failed: ${error?.message}`);
        if (opens === 'before' && worker === 'retained' && over)
          throw new Error('the answer ended before it was asked to');
        if (opens) server ??= await asks('finish');
        if (worker === 'replaced') await answer;
        else if (opens) await turns(() => over);
        return {
          exitCode: exitCode as number | null,
          worker: worker as string,
          ...(holds && { held }),
          ...(opens && { answer: over ? await answer : 'open', server }),
          ...(reads && { text: (await project.fs.readFile(reads, 'utf8')) as string }),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), ...given },
  );
}

/** The page's server: an answer's head at once, its end once `/finish` was asked for. */
const server = (
  goesOn: string,
) => `const net = require('node:net'); const peers = []; const answers = []; let asked = false;
const echo = net.createServer((c) => peers.push(c)).listen(0);
require('node:http').createServer((q, s) => {
  if (q.url.endsWith('/finish')) { asked = true; for (const c of peers) c.write('x'); for (const a of answers) a.end('|'); return void s.end('serves'); }
  if (q.url.endsWith('/ping')) return void s.end('serves');
  ${goesOn}
}).listen(4592); void 0`;
/** Nothing but the open answer: no timer that could hold a command in its place. */
const WAITS = "s.write('head'); answers.push(s);";
const TIMERS = "s.write('head'); const go = () => (asked ? s.end('|') : setTimeout(go, 50)); go();";
const SERVES = "console.log('up'); setInterval(() => {}, 1000);";
/** Runs `last` once the page wrote `go`. */
const onceTold = (last: string) =>
  `console.log('up'); const t = setInterval(() => { if (require('node:fs').existsSync('go')) { clearInterval(t); ${last} } }, 20);`;
const after200ms = (last: string) => `${SERVES} setTimeout(() => { ${last} }, 200);`;
const forced = (when: (last: string) => string) =>
  [
    ['a Stop', when("console.log('stop me'); setInterval(() => {}, 1000);"), 130],
    ['exit()', when('process.exit(3);'), 3],
    ['a throw', when("throw new Error('x');"), 1],
  ] as const;

// Node's value only from a whole repair: a command that ends with the answer open may still cost the Worker (red too).
test("declared, no-COI: an answer of the page's server holds the command it was begun beside", async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  expect(
    await run(page, {
      evaluated: server(WAITS),
      files: { 'main.cjs': onceTold("console.log('done');") },
      file: 'main.cjs',
      opens: 'beside',
      holds: true,
    }),
  ).toEqual({ exitCode: 0, worker: 'retained', held: true, answer: 'head|', server: '200 serves' }); // Node: not held
});

for (const [how, source, exitCode] of forced(onceTold))
  test(`declared, no-COI: ${how} beside an answer of the page's server begun meanwhile replaces the Worker, the server with it`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    expect(
      await run(page, {
        evaluated: server(WAITS),
        files: { 'main.cjs': source },
        file: 'main.cjs',
        opens: 'beside',
        ...(how === 'a Stop' && { stops: true }),
      }),
    ).toEqual({ exitCode, worker: 'replaced', answer: 'cut', server: '503' }); // Node: 'head|', '200 serves'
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
const TEST = `require('node:test')('writes', () => ${WRITES});`;
const JOB = `Promise.resolve().then(() => ${WRITES});`;
const THROWS = "throw new Error('load failed');";
for (const [name, file, source, exitCode] of [
  ['a test registered before the file throws', 'main.cjs', `${TEST} ${THROWS}`, 7],
  [
    'a test registered before an ES module throws',
    'main.mjs',
    `import test from 'node:test'; import { writeFileSync } from 'node:fs'; test('writes', () => writeFileSync('data.json', 'changed')); ${THROWS}`,
    7,
  ],
  [
    'a test registered before a module that is missing',
    'main.cjs',
    `${TEST} require('./missing.js');`,
    7,
  ],
  ['a test registered before exit()', 'main.cjs', `${TEST} process.exit(3);`, 3],
  ['a promise job queued before the file throws', 'main.cjs', `${JOB} ${THROWS}`, 1],
  ['a promise job queued before exit()', 'main.cjs', `${JOB} process.exit(3);`, 3],
] as const)
  test(`declared, no-COI: ${name} still runs, and its file is saved`, async ({ page }) => {
    const files = { 'data.json': 'original', [file]: source };
    expect(inNode(files, file)).toEqual({ exitCode, text: 'original' });
    await page.goto('/no-coi-harness.html');
    expect(await run(page, { files, file, reads: 'data.json' })).toEqual({
      exitCode,
      worker: 'retained',
      text: 'changed',
    });
  });

const GOES_ON_BY = {
  // Node's value only from a whole repair: a chain that merely lives on costs the Worker (red too).
  'a chain of timers': TIMERS,
  // The same.
  'a chain of immediates':
    "s.write('head'); const go = () => (asked ? s.end('|') : setImmediate(go)); go();",
  "a socket's data":
    "const c = net.connect(echo.address().port, () => s.write('head')); c.on('data', () => { c.destroy(); s.end('|'); });",
  "an unref'd interval":
    "s.write('head'); const t = setInterval(() => { if (asked) { clearInterval(t); s.end('|'); } }, 50).unref();",
};
for (const [by, goesOn] of Object.entries(GOES_ON_BY)) {
  const whole = by === "an unref'd interval"; // The control: an answer that is alive ends when asked to.
  const ends = [
    ...(by === "a socket's data"
      ? ([['its own end', "console.log('up'); setTimeout(() => {}, 200);", 0]] as const)
      : []),
    // No Stop beside the immediates: 200 ms after the first output, by the page's clock, it replaced the Worker in 12 runs
    // of 300 (`stop-200`, the backlog entry).
    ...forced(after200ms).filter(([how]) => how !== 'a Stop' || by !== 'a chain of immediates'),
  ];
  test(`${whole ? '' : 'declared, '}no-COI: an answer open before a command goes on by ${by}: ${ends.map(([how]) => how).join(', ')}: ${whole ? 'it is whole' : 'it stays open, with no error'}`, async ({
    page,
  }) => {
    await page.goto('/no-coi-harness.html');
    for (const [how, source, exitCode] of ends)
      expect
        .soft(
          await run(page, {
            evaluated: server(goesOn),
            files: { 'main.cjs': source },
            file: 'main.cjs',
            opens: 'before',
            ...(how === 'a Stop' && { stops: true }),
          }),
          how,
        )
        .toEqual({
          exitCode,
          worker: 'retained',
          answer: whole ? 'head|' : 'open', // Node: 'head|'
          server: '200 serves',
        });
  });
}

test('declared, no-COI: a SIGINT listener of the page takes the Stop of a command that has none', async ({
  page,
}) => {
  // Ends by itself once the page's listener has run.
  const ends =
    "const t = setInterval(() => { if (process.exitCode === 9) clearInterval(t); }, 20); console.log('stop me');";
  const child = spawn(process.execPath, ['-e', ends]);
  child.stdout.once('data', () => child.kill('SIGINT'));
  expect(await new Promise((done) => child.on('exit', (_, signal) => done(signal)))).toBe('SIGINT'); // 130
  await page.goto('/no-coi-harness.html');
  const evaluated = "process.on('SIGINT', () => { process.exitCode = 9; }); void 0";
  for (const [source, seen] of [
    [ends, { exitCode: 9, worker: 'retained' }],
    [
      "console.log('stop me'); setInterval(() => {}, 1000);",
      { exitCode: null, worker: 'replaced' },
    ],
  ] as const)
    expect(
      await run(page, { evaluated, files: { 'main.cjs': source }, file: 'main.cjs', stops: true }),
    ).toEqual(seen);
});
