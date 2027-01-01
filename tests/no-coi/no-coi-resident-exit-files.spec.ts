import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from './fixtures/test.ts';

/** What a server of `startBin` wrote, after it ended by itself: Node's disk is the expected tree. */
const SERVER = new URL('./fixtures/exit-files-server.cjs', import.meta.url);
const LIST = new URL('./fixtures/exit-files-list.cjs', import.meta.url);
const COMMAND = new URL('./fixtures/exit-files-command.cjs', import.meta.url);
const PORT = 5232;
/** Written by the host before the server starts: one the server overwrites, one it removes. */
const BEFORE = { 'pre.txt': 'pre', 'over.txt': 'host', 'gone.txt': 'gone' };

/** What reading the files threw there, after the program broke `Array.prototype.sort`. */
const THROWN = [
  'error',
  'no error',
  'symbol message',
  'message getter throws',
  'toString throws',
  'text',
  'longest string',
  'frozen proxy',
] as const;

type Step =
  | readonly ['start', string]
  | readonly ['host' | 'launch' | 'settle' | 'restart' | 'command' | 'close' | 'list' | 'dispose']
  | readonly ['end', 'exit' | 'throw' | 'close' | 'writing' | (typeof THROWN)[number]];

const program = (url: URL) => fileURLToPath(url);

async function inNode(plan: readonly Step[], port: number) {
  const cwd = mkdtempSync(join(tmpdir(), 'exit-files-'));
  for (const [name, text] of Object.entries(BEFORE)) writeFileSync(join(cwd, name), text);
  const node = (url: URL, args: string[] = []) =>
    spawn(process.execPath, [program(url), ...args], { cwd });
  const output = async (child: ChildProcess) => {
    let out = '';
    child.stdout?.on('data', (chunk) => {
      out += chunk;
    });
    await once(child, 'close');
    return out;
  };
  const lists: unknown[] = [];
  const exits: unknown[] = [];
  let server: ChildProcess | undefined;
  let name = '';
  try {
    for (const [step, arg] of plan) {
      if (step === 'start' || step === 'restart') {
        name = arg ?? name;
        server = node(SERVER, [String(port), name]);
        await once(server.stdout as NodeJS.ReadableStream, 'data');
      } else if (step === 'host') writeFileSync(join(cwd, 'host.txt'), 'host');
      else if (step === 'end') {
        const closed = once(server as ChildProcess, 'exit');
        await fetch(`http://localhost:${port}/end?how=${arg}`).then((response) => response.text());
        const [exitCode] = await closed;
        exits.push({ type: 'exit', reason: 'exited', exitCode });
      } else if (step === 'command') await output(node(COMMAND));
      else if (step === 'list') lists.push(JSON.parse(await output(node(LIST))));
    }
    return { lists, exits };
  } finally {
    if (server !== undefined && server.exitCode === null && server.signalCode === null) {
      const gone = once(server, 'exit');
      server.kill('SIGKILL');
      await gone;
    }
    rmSync(cwd, { recursive: true });
  }
}

const WORKER = 'packages/workbench/src/workers/no-coi-toolchain-worker.ts';
const UNCLONABLE = 'tests/no-coi/fixtures/no-coi-toolchain-unclonable-worker.ts';

async function inRifty(
  page: Page,
  plan: readonly Step[],
  storage?: 'ephemeral',
  workerFile = WORKER,
) {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, plan, port, sources, storage, workerFile }) => {
      // Each end frame's fields, as the page receives it.
      const frames: string[][] = [];
      const Native = Worker;
      globalThis.Worker = class extends Native {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          this.addEventListener('message', ({ data }) => {
            if (data?.type === 'toolchain-terminal') frames.push(Object.keys(data).sort());
          });
        }
      };
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        ...(storage === undefined ? {} : { storage: { persistence: storage } }),
        toolchain: {
          workerUrl: `/@fs${root}/${workerFile}`,
        },
      });
      try {
        for (const [path, text] of Object.entries(sources)) await sandbox.fs.writeFile(path, text);
        const exits: unknown[] = [];
        let printed = '';
        let stderr = '';
        sandbox.runtime.on((event: { type: string; reason?: string; chunk?: string }) => {
          if (event.type === 'exit' && event.reason !== 'reset') exits.push(event);
          if (event.type === 'stdout') printed += event.chunk;
          if (event.type === 'stderr') stderr += event.chunk;
        });
        const app = sandbox.project({ root: '/app' });
        const run = async (line: string) => {
          const { exitCode, stdout, stderr } = await app.run(line).completion;
          if (exitCode !== 0) throw new Error(`${line}: ${exitCode} ${stderr}`);
          return stdout;
        };
        const lists: unknown[] = [];
        const reports: unknown[] = [];
        let previewUrl = '';
        for (const [step, arg] of plan) {
          const ended = exits.length;
          const exited = async () => {
            for (let look = 0; look < 600 && exits.length === ended; look++)
              await new Promise((resolve) => setTimeout(resolve, 50));
          };
          if (step === 'start') {
            const binPath = `/app/node_modules/.bin/${arg === 'quiet' ? 'quiet' : 'serve'}`;
            const bin = { cwd: '/app', binPath, port };
            ({ previewUrl } = await sandbox.toolchain.startBin({ ...bin, args: [`${port}`, arg] }));
          } else if (step === 'launch') {
            // It wrote, and does not listen yet.
            const bin = { cwd: '/app', binPath: '/app/node_modules/.bin/slow', port, args: [] };
            sandbox.toolchain.startBin(bin).catch(() => {});
            for (let look = 0; look < 600 && !printed.includes('wrote'); look++)
              await new Promise((resolve) => setTimeout(resolve, 50));
            if (!printed.includes('wrote')) throw new Error('the slow server did not run');
          } else if (step === 'host') await sandbox.fs.writeFile('/app/host.txt', 'host');
          else if (step === 'end') {
            await fetch(`${previewUrl}end?how=${arg}`).then((response) => response.text());
            await exited();
          } else if (step === 'close') {
            // The Worker ends before its program does: no end frame of the program's.
            void sandbox.runtime
              .eval("globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.close()")
              .catch(() => {});
            await exited();
          } else if (step === 'settle') reports.push(await sandbox.stopResident());
          else if (step === 'restart') {
            const { unflushedWrites, resident } = await sandbox.restart({ preview: { src: '' } });
            reports.push({ unflushedWrites, resident: resident !== null });
          } else if (step === 'dispose') reports.push(await sandbox.dispose());
          else if (step === 'command') await run('node command.cjs');
          else if (step === 'list') lists.push(JSON.parse(await run('node list.cjs')));
        }
        const names = async () =>
          (await sandbox.fs.readdir('/app')).map(({ name }: { name: string }) => name);
        const files = (plan.some(([step]) => step === 'dispose') ? [] : await names())
          .filter((name: string) => name.endsWith('.txt'))
          .sort();
        return { lists, exits, reports, frames, stderr, files };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root: process.cwd().replaceAll('\\', '/'),
      plan,
      port: PORT,
      storage,
      workerFile,
      sources: {
        ...Object.fromEntries(Object.entries(BEFORE).map(([name, text]) => [`/app/${name}`, text])),
        '/app/node_modules/.bin/serve': "#!/usr/bin/env node\nimport('../../serve.cjs');\n",
        '/app/serve.cjs': readFileSync(SERVER, 'utf8'),
        // A server that writes nothing.
        '/app/node_modules/.bin/quiet': "#!/usr/bin/env node\nimport('../../quiet.cjs');\n",
        '/app/quiet.cjs':
          "require('node:http').createServer((req, res) => res.end('up')).listen(+process.argv[2]);",
        '/app/node_modules/.bin/slow': "#!/usr/bin/env node\nimport('../../slow.cjs');\n",
        '/app/slow.cjs':
          "require('node:fs').writeFileSync('slow.txt', 'slow'); console.log('wrote'); setInterval(() => {}, 1000);",
        '/app/list.cjs': readFileSync(LIST, 'utf8'),
        '/app/command.cjs': readFileSync(COMMAND, 'utf8'),
      },
    },
  );
}

const settled = { unflushedWrites: false, resident: null };
/** Nothing vouches for what the server wrote in memory storage, whether it wrote or not (the page cannot tell). */
const unvouched = { unflushedWrites: true, resident: null };

for (const [at, how] of (['exit', 'throw', 'close'] as const).entries())
  test(`no-COI memory storage: what a server of startBin wrote outlives its own end: ${how}`, async ({
    page,
  }) => {
    const plan: Step[] = [['start', 'one'], ['host'], ['end', how], ['settle'], ['list']];
    const node = await inNode(plan, 5240 + at);
    const rifty = await inRifty(page, plan, 'ephemeral');
    expect(rifty.exits).toEqual(node.exits);
    expect(rifty.lists).toEqual(node.lists);
    expect(rifty.reports).toEqual([settled]);
  });

test('no-COI memory storage: a write in flight at the exit is whole, empty or absent, as in Node', async ({
  page,
}) => {
  const plan: Step[] = [['start', 'one'], ['end', 'writing'], ['settle'], ['list']];
  const node = await inNode(plan, 5243);
  const rifty = await inRifty(page, plan, 'ephemeral');
  const writing = 'one-writing.bin';
  const without = ({ lists }: { lists: unknown[] }) =>
    lists.map((tree) => ({ ...(tree as Record<string, string>), [writing]: undefined }));
  expect(rifty.exits).toEqual(node.exits);
  expect(without(rifty)).toEqual(without(node));
  const whole = Buffer.alloc(32 << 20, 1);
  const full = `${whole.length} ${createHash('sha1').update(whole).digest('hex')}`;
  // invariant: an exit does not wait for a pending `fs.writeFile` parity: this row's own Node run
  const inNodeToo = (node.lists[0] as Record<string, string>)[writing];
  expect([undefined, '', full]).toContain(inNodeToo);
  expect([undefined, '', full]).toContain((rifty.lists[0] as Record<string, string>)[writing]);
});

test('no-COI memory storage: two servers one after another each keep what they wrote', async ({
  page,
}) => {
  const plan: Step[] = [
    ['start', 'one'],
    ['host'],
    ['end', 'exit'],
    ['settle'],
    ['start', 'two'],
    ['end', 'close'],
    ['settle'],
    ['list'],
  ];
  const node = await inNode(plan, 5244);
  const rifty = await inRifty(page, plan, 'ephemeral');
  expect(rifty.exits).toEqual(node.exits);
  expect(rifty.lists).toEqual(node.lists);
  expect(rifty.reports).toEqual([settled, settled]);
});

// A project command beside a resident is refused (README): the one before it sent the host an image too.
test('no-COI memory storage: a project command before the server keeps its files and the server its own', async ({
  page,
}) => {
  const plan: Step[] = [['command'], ['start', 'one'], ['end', 'exit'], ['settle'], ['list']];
  const node = await inNode(plan, 5245);
  const rifty = await inRifty(page, plan, 'ephemeral');
  expect(rifty.exits).toEqual(node.exits);
  expect(rifty.lists).toEqual(node.lists);
});

test('no-COI memory storage: restart() after the server ended starts it over what it wrote', async ({
  page,
}) => {
  const plan: Step[] = [
    ['start', 'one'],
    ['end', 'exit'],
    ['restart'],
    ['end', 'close'],
    ['settle'],
    ['list'],
  ];
  const node = await inNode(plan, 5246);
  const rifty = await inRifty(page, plan, 'ephemeral');
  expect(rifty.exits).toEqual(node.exits);
  expect(rifty.lists).toEqual(node.lists);
  expect(rifty.reports).toEqual([{ unflushedWrites: false, resident: true }, settled]);
});

test('no-COI OPFS storage: a server that ended keeps its files on disk, its end frame carries none', async ({
  page,
}) => {
  const plan: Step[] = [['start', 'one'], ['host'], ['end', 'exit'], ['settle'], ['list']];
  const node = await inNode(plan, 5247);
  const rifty = await inRifty(page, plan);
  expect(rifty.exits).toEqual(node.exits);
  expect(rifty.lists).toEqual(node.lists);
  expect(rifty.frames).toEqual([['exitCode', 'reason', 'type']]);
});

test('[fault: peer-death] no-COI memory storage: a Worker gone before its program ended loses its writes as a crash', async ({
  page,
}) => {
  const rifty = await inRifty(
    page,
    [['start', 'one'], ['close'], ['settle'], ['list']],
    'ephemeral',
  );
  // The crash is the signal: `exit` with reason `error`, no exit code; the host's own files stay.
  expect(rifty.exits).toEqual([{ type: 'exit', reason: 'error' }]);
  expect(rifty.frames).toEqual([['reason', 'type']]);
  expect(rifty.lists).toEqual([BEFORE]);
  expect(rifty.reports).toEqual([unvouched]);
});

// The program broke what the image is read with; the browser refuses to clone it.
for (const [how, why, workerFile] of [
  ...THROWN.map(
    (how) =>
      [how, how === 'error' || how === 'text' ? 'no sort' : 'unknown error', WORKER] as const,
  ),
  ['exit', 'Data cannot be cloned, out of memory.', UNCLONABLE] as const,
])
  test(`[fault: torn-write] no-COI memory storage: files that cannot be handed over are told and reported unflushed: ${how}: ${why}`, async ({
    page,
  }) => {
    const plan: Step[] = [['start', 'one'], ['host'], ['end', how], ['settle']];
    const rifty = await inRifty(page, plan, 'ephemeral', workerFile);
    expect(rifty.exits).toEqual([{ type: 'exit', reason: 'exited', exitCode: 3 }]);
    expect(rifty.stderr).toBe(`[rifty] the files it wrote are not kept: ${why}\n`);
    expect(rifty.frames).toEqual([['exitCode', 'reason', 'type']]);
    expect(rifty.reports).toEqual([unvouched]);
    // All of the host's, none of the server's.
    expect(rifty.files).toEqual([...Object.keys(BEFORE), 'host.txt'].sort());
  });

test('no-COI memory storage: stopResident() of a server that wrote and does not listen yet reports it unflushed', async ({
  page,
}) => {
  const rifty = await inRifty(page, [['launch'], ['settle'], ['list']], 'ephemeral');
  expect(rifty.reports).toEqual([unvouched]);
  expect(rifty.lists).toEqual([BEFORE]);
});

// Stop of a server still running: its Worker goes without an end frame.
for (const name of ['one', 'quiet'])
  test(`no-COI memory storage: stopResident() of a running server reports its writes unflushed: ${name}`, async ({
    page,
  }) => {
    const rifty = await inRifty(page, [['start', name], ['settle']], 'ephemeral');
    expect(rifty.reports).toEqual([unvouched]);
    expect(rifty.frames).toEqual([]);
  });

test('no-COI memory storage: restart() of a running server reports its writes unflushed', async ({
  page,
}) => {
  const rifty = await inRifty(page, [['start', 'one'], ['restart']], 'ephemeral');
  expect(rifty.reports).toEqual([{ unflushedWrites: true, resident: true }]);
});

test('no-COI memory storage: with no server, stopResident() and restart() report as before', async ({
  page,
}) => {
  const rifty = await inRifty(page, [['settle'], ['restart']], 'ephemeral');
  expect(rifty.reports).toEqual([settled, { unflushedWrites: false, resident: false }]);
});

test('no-COI OPFS storage: stopResident() of a running server keeps its files, reported flushed', async ({
  page,
}) => {
  const plan: Step[] = [['start', 'one'], ['settle'], ['list']];
  const rifty = await inRifty(page, plan);
  expect(rifty.reports).toEqual([settled]);
  // Node's tree of a server that started and was stopped: what it wrote as it started.
  const node = await inNode([['start', 'one'], ['list']], 5248);
  expect(rifty.lists).toEqual(node.lists);
});

test("no-COI memory storage: dispose() reports a running server's writes unflushed, an ended one's not", async ({
  page,
}) => {
  const running = await inRifty(page, [['start', 'one'], ['dispose']], 'ephemeral');
  const ended = await inRifty(page, [['start', 'one'], ['end', 'exit'], ['dispose']], 'ephemeral');
  const none = await inRifty(page, [['dispose']], 'ephemeral');
  expect([running, ended, none].map(({ reports }) => reports)).toEqual([
    [{ unflushedWrites: true }],
    [{ unflushedWrites: false }],
    [{ unflushedWrites: false }],
  ]);
});
