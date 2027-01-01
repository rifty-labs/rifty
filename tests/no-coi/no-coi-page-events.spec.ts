// B12: an event of the page's own that falls in the last turns of a command is told, as in Node, where the page is
// another process. In Chromium a file watcher's is a posted task (`timers-poll.ts`), refused to a process that is
// ending; the page's is not its.
import { expect, test } from './fixtures/test.ts';

const COMMANDS = 20;
/** `pageAtExit()`, called in the command's 'exit': the page changes the file it watches. */
const PAGE = `const fs = require('node:fs'), { AsyncResource } = require('node:async_hooks');
fs.writeFileSync('/app/watched', '0');
globalThis.events = { asked: 0, watch: [] };
fs.watch('/app/watched', { interval: 20 }, () => { const text = fs.readFileSync('/app/watched', 'utf8'); if (!events.watch.includes(text)) events.watch.push(text); });
globalThis.pageAtExit = AsyncResource.bind(() => { const text = String(++events.asked); fs.writeFileSync('/app/watched', text); });
require('node:http').createServer((q, s) => s.end(JSON.stringify(events))).listen(4592); void 0`;
/** The listener holds its turn past the watcher's next look, which so comes in the turns of the end. */
const EXIT =
  "process.on('exit', () => { pageAtExit(); const until = Date.now() + 40; while (Date.now() < until); });";
const ENDS = {
  'ends of itself': { source: EXIT, exitCode: 0 },
  'exits by exit()': { source: `${EXIT} setTimeout(() => process.exit(3), 5);`, exitCode: 3 },
  throws: { source: `${EXIT} setTimeout(() => { throw new Error('x'); }, 5);`, exitCode: 1 },
  // Ctrl-C ends a program that does not listen at once, without 'exit'.
  'is stopped': {
    source: `${EXIT} process.on('SIGINT', () => process.exit(130)); setInterval(() => {}, 1000); console.log('up');`,
    exitCode: 130,
  },
};

for (const [name, { source, exitCode }] of Object.entries(ENDS))
  test(`no-COI: a command that ${name}; the page hears its file's change, ${COMMANDS} times`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const seen = await page.evaluate(
      async ({ root, PAGE, COMMANDS, source, stop }) => {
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
          await project.fs.writeFile('main.cjs', source);
          const told = new Promise<string>((resolve) =>
            sandbox.runtime.on(
              (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                for (const open of event.ports ?? [])
                  if (open.port === 4592) resolve(open.previewUrl);
              },
            ),
          );
          const evaluated = await sandbox.runtime.eval(PAGE);
          if (!evaluated.ok) throw new Error(evaluated.error?.message);
          const base = await told;
          const events = async () =>
            (await (await fetch(base)).json()) as { asked: number; watch: string[] };
          const ends = new Set<string>();
          for (let n = 1; n <= COMMANDS; n++) {
            const run = project.run('node main.cjs');
            if (stop) {
              await new Promise<void>((up) =>
                run.onOutput(({ chunk }: { chunk: string }) => {
                  if (chunk.includes('up')) up();
                }),
              );
              void run.stop();
            }
            const { exitCode, worker } = await run.completion;
            ends.add(`${exitCode} ${worker}`);
            // Told before the next change, or never.
            for (const until = Date.now() + 1500; Date.now() < until; ) {
              if ((await events()).watch.includes(String(n))) break;
              await new Promise((done) => setTimeout(done, 20));
            }
          }
          const { asked, watch } = await events();
          return { ends: [...ends], asked, heard: watch.filter((text) => text !== '0').length };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        PAGE,
        COMMANDS,
        source,
        stop: name === 'is stopped',
      },
    );
    expect(seen).toEqual({
      ends: [`${exitCode} retained`],
      asked: COMMANDS,
      heard: COMMANDS,
    });
  });
