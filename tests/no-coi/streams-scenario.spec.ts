import { CONSUMER_PINS } from '../../packages/isolate-host/tests/stream-consumer-pins.ts';
import {
  CONSUMERS,
  differingRows,
  maskCounts,
  nodePin,
} from '../../packages/isolate-host/tests/stream-consumers.ts';
import {
  ARCHIVE,
  BROWSER_SKIPPED_ROWS,
  CARRIER,
  MATRICES,
  NODE_RACE_ROWS,
  type Program,
  entriesOf,
  inNode,
  manifest,
  programFile,
  sha256Entry,
  skipArgs,
  verdict,
  withoutRaceRows,
  workspace,
} from '../../packages/isolate-host/tests/streams-scenario.ts';
import {
  type Pin,
  browserMasks,
  masked,
  pinOf,
} from '../../packages/isolate-host/tests/zlib-scenario.ts';
import { STEP_URL, UNPACK, serveSteps } from '../browser-unit/fixtures/zlib-scenario.ts';
import { type Page, expect, test } from './fixtures/test.ts';

// node-streams goal carrier (backlog epics/node-streams-as-in-node/map.md item 0), no-COI SDK host
// (Chromium). Each case has its own page and sandbox: the program's files unpacked by a guest
// `node` to `/ss/s<id>` (the zlib carrier's helpers), run as `project({ root }).run('node
// <program>')` against live `node <program>` over the same files. Today's outcome pinned whole
// (with the run's `status` and failure); the owning unit compares with Node. COI Workbench twin:
// tests/browser-unit.

/** The completion's `error`, its `stack` under `browserMasks`. */
type Failure = Readonly<Record<string, string>>;
interface SdkPin extends Pin {
  readonly status: string;
  readonly worker: string;
  readonly effects: unknown;
  readonly failure: Failure | null;
}

/**
 * Today's outcome, measured on main d19d891b9: whole stderr under `browserMasks`. A guard has none.
 * A throw from an async task fails the run (exit code null; backlog
 * distribution/no-coi-command-unhandled-rejection-exit).
 */
const PINS: Readonly<Record<string, SdkPin>> = {
  'm10-abort-order-leak': {
    exitCode: 0,
    stdout: `a guest abort listener added after pipeline sees the source destroyed => guest sees destroyed=true
listeners left on the signal after 10000 completed reduce({signal}) => listeners=n/a
listeners left on the signal after 40000 completed finished(r, {signal}) => listeners=n/a
`,
    stderr: '',
    output: null,
    status: 'exited',
    worker: 'retained',
    effects: {
      applied: 'no',
      persistence: 'flushed',
    },
    failure: null,
  },
  'b1-bindings': {
    exitCode: 0,
    stdout: `Buffer.isEncoding per name => utf8:true UTF8:true utf-8:true UTF-8:true Utf8:true ucs2:true UCS2:true ucs-2:true utf16le:true UTF16LE:true utf-16le:true latin1:true LATIN1:true binary:true BINARY:true base64:true BASE64:true base64url:true hex:true HEX:true ascii:true ASCII:true nope:false '':false
buf.toString(name) per name => utf8:41fd00fdfd UTF8:41fd00fdfd utf-8:41fd00fdfd UTF-8:41fd00fdfd Utf8:41fd00fdfd ucs2:4100 UCS2:4100 ucs-2:4100 utf16le:4100 UTF16LE:4100 utf-16le:4100 latin1:41e900ff80 LATIN1:41e900ff80 binary:41e900ff80 BINARY:41e900ff80 base64:51656b412f34413d BASE64:51656b412f34413d base64url:51656b415f3441 hex:34316539303066663830 HEX:34316539303066663830 ascii:4169007f00 ASCII:4169007f00 nope:threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: nope '':threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: 
Buffer.from(str, name) per name => utf8:41c3a9 UTF8:41c3a9 utf-8:41c3a9 UTF-8:41c3a9 Utf8:41c3a9 ucs2:4100e900 UCS2:4100e900 ucs-2:4100e900 utf16le:4100e900 UTF16LE:4100e900 utf-16le:4100e900 latin1:41e9 LATIN1:41e9 binary:41e9 BINARY:41e9 base64: BASE64: base64url: hex: HEX: ascii:41e9 ASCII:41e9 nope:threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: nope '':41c3a9
new StringDecoder(name).write+end per name => utf8:41fd00fdfd UTF8:41fd00fdfd utf-8:41fd00fdfd UTF-8:41fd00fdfd Utf8:41fd00fdfd ucs2:4100 UCS2:4100 ucs-2:4100 utf16le:4100 UTF16LE:4100 utf-16le:4100 latin1:41e900ff80 LATIN1:41e900ff80 binary:41e900ff80 BINARY:41e900ff80 base64:51656b412f34413d BASE64:51656b412f34413d base64url:51656b415f3441 hex:34316539303066663830 HEX:34316539303066663830 ascii:4169007f00 ASCII:4169007f00 nope:threw TypeError ERR_UNKNOWN_ENCODING: Unknown encoding: nope '':41fd00fdfd
events.addAbortListener => typeof=function,aborted,disposable=function
fs.writev / fs.fsync / fs.writevSync / fs.fsyncSync types => writev:function fsync:function writevSync:function fsyncSync:function fdatasync:function
fs.read callback vs a timer due now => timer,immediate,read cb
fs.write then fs.close in the same tick: bytes land => write cb ok,close cb ok,"data"
`,
    stderr: '',
    output: `b.txt sha256 ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
w.txt sha256 3a6eb0790f39ac87c94f3856b2dd2c5d110e6811602261a9a923d3bb23adc8b7
`,
    status: 'exited',
    worker: 'retained',
    effects: {
      applied: 'yes',
      persistence: 'flushed',
    },
    failure: null,
  },
};

/** A run's cap: with the oracle's bound, below the test's 300 s. */
const RUN_CAP_MS = 180_000;
const root = process.cwd().replaceAll('\\', '/');
const masks = browserMasks(root);

interface SdkRun {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
  readonly status: string;
  readonly worker: string;
  readonly effects: unknown;
  readonly failure: Failure | null;
  /** Written file → its bytes (an archive) or its sha256 by the page's WebCrypto. */
  readonly files: [string, { bytes: number[] } | { sha256: string }][];
}

/**
 * The program's run in a fresh SDK sandbox on `page`, its written files read back by the page.
 * `serviceWorker`: the sandbox registers its service worker (the no-COI child route needs it).
 */
async function inSdk(
  page: Page,
  p: Program,
  args: readonly string[],
  serviceWorker = false,
): Promise<SdkPin> {
  await serveSteps(page, () => new Map([[p.id, { files: workspace(p) }]]));
  await page.goto('/no-coi-harness.html');
  const r = await page.evaluate(
    async ({ root, url, id, program, args, unpack, archive, cap, sw }): Promise<SdkRun> => {
      interface Outcome {
        stdout: string;
        stderr: string;
        exitCode: number | null;
        status: string;
        worker: string;
        effects: unknown;
        error?: Record<string, string>;
      }
      interface Sandbox {
        fs: {
          writeFile(p: string, d: Uint8Array | string): Promise<void>;
          readFile(p: string): Promise<Uint8Array>;
          readdir(p: string): Promise<readonly { name: string; isDirectory: boolean }[]>;
        };
        project(o: { root: string }): {
          run(line: string): { completion: Promise<Outcome>; stop(): Promise<unknown> };
        };
        dispose(): void;
      }
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = (await createSandbox({
        requireCrossOriginIsolation: false,
        ...(sw ? { serviceWorkerUrl: '/sw.js' } : { skipServiceWorker: true }),
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      })) as Sandbox;
      try {
        const body = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await sandbox.fs.writeFile(`/ss/s${id}.bin`, body);
        await sandbox.fs.writeFile('/ss/zunpack.cjs', unpack);
        const unpacked = await sandbox
          .project({ root: '/ss' })
          .run(`node zunpack.cjs s${id}.bin s${id}`).completion;
        if (unpacked.exitCode !== 0) throw new Error(`unpack: ${unpacked.stderr}`);
        const dir = `/ss/s${id}`;
        const run = sandbox.project({ root: dir }).run(['node', program, ...args].join(' '));
        const first = await Promise.race([
          run.completion,
          new Promise<'cap'>((res) => setTimeout(() => res('cap'), cap)),
        ]);
        if (first === 'cap') {
          await run.stop();
          throw new Error(`${id}: no exit within ${cap / 1000} s`);
        }
        const done = first;
        const files: [string, { bytes: number[] } | { sha256: string }][] = [];
        const walk = async (rel: string): Promise<void> => {
          for (const e of await sandbox.fs.readdir(rel === '' ? dir : `${dir}/${rel}`)) {
            const path = rel === '' ? e.name : `${rel}/${e.name}`;
            if (path === 'node_modules' || path === program) continue;
            if (e.isDirectory) {
              await walk(path);
              continue;
            }
            const b = await sandbox.fs.readFile(`${dir}/${path}`);
            files.push([
              path,
              new RegExp(archive).test(path)
                ? { bytes: Array.from(b) }
                : {
                    sha256: Array.from(
                      new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(b))),
                      (x) => x.toString(16).padStart(2, '0'),
                    ).join(''),
                  },
            ]);
          }
        };
        await walk('');
        const e = done.error;
        return {
          stdout: done.stdout,
          stderr: done.stderr,
          exitCode: done.exitCode,
          status: done.status,
          worker: done.worker,
          effects: done.effects,
          failure: e === undefined ? null : { ...e },
          files,
        };
      } finally {
        sandbox.dispose();
      }
    },
    {
      root,
      url: `${STEP_URL}${p.id}`,
      id: p.id,
      program: programFile(p),
      args,
      unpack: UNPACK,
      archive: ARCHIVE.source,
      cap: RUN_CAP_MS,
      sw: serviceWorker,
    },
  );
  const entries = await Promise.all(
    r.files.map(([path, f]) =>
      'sha256' in f
        ? [[path, sha256Entry(f.sha256)] as [string, string]]
        : entriesOf(path, Uint8Array.from(f.bytes)),
    ),
  );
  const pin = pinOf(
    { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr, output: manifest(entries.flat()) },
    masks,
  );
  const failure =
    r.failure === null
      ? null
      : Object.fromEntries(
          Object.entries(r.failure).map(([k, v]) => [k, k === 'stack' ? masked(v, masks) : v]),
        );
  return { ...pin, status: r.status, worker: r.worker, effects: r.effects, failure };
}

// Only the carrier has installed packages. Probe it separately so the Node
// comparison still runs the uninstrumented program. graceful-fs locks a global
// queue even when loaded transitively by ExcelJS or unzipper.
async function expectedWorker(p: Program, args: string[]) {
  if (!CARRIER.includes(p)) return 'retained';
  const program = new TextDecoder().decode(workspace(p).get(programFile(p)));
  const source = `{
    const before = new Set(Reflect.ownKeys(globalThis));
    process.once('exit', () => {
      const locked = Reflect.ownKeys(globalThis).some(key =>
        !before.has(key) && !Object.getOwnPropertyDescriptor(globalThis,key).configurable);
      console.error('new locked global:', locked);
    });
  }
  ${program}`;
  const probe = await inNode({ ...p, source }, args);
  expect(probe.stderr).toMatch(/new locked global: (true|false)\n$/u);
  return probe.stderr.endsWith('new locked global: true\n') ? 'replaced' : 'retained';
}

test.describe('node-streams goal scenario vs Node (no-COI SDK)', () => {
  for (const p of [...CARRIER, ...MATRICES]) {
    const rows = BROWSER_SKIPPED_ROWS[p.id] ?? [];
    const title = [verdict(p), ...rows.map((r) => `row «${r.row}» skipped ${r.why}`)].join('; ');
    test(`${p.id} ${p.title} — ${title}`, async ({ page }) => {
      test.setTimeout(300_000);
      const args = skipArgs(rows);
      const rifty = await inSdk(page, p, args);
      const node = {
        ...pinOf(await inNode(p, args)),
        status: 'exited',
        worker: await expectedWorker(p, args),
        effects: rifty.effects,
        failure: null,
      };
      const pin = PINS[p.id];
      // A pin when an owner is named, or when Node races a row (the pin keeps the guest's line of it).
      const races = p.id in NODE_RACE_ROWS;
      expect(pin === undefined, 'a pin exactly when an owner is named or Node races a row').toBe(
        p.owners.length === 0 && !races,
      );
      if (pin === undefined) return expect(rifty).toEqual(node);
      expect(rifty).toEqual(pin);
      const mine = withoutRaceRows(p.id, rifty);
      const live = withoutRaceRows(p.id, node, true);
      // No owner left: a guard, equal to live Node but its race rows.
      if (p.owners.length === 0)
        return expect(mine, 'a guard: Node-race rows dropped').toEqual(live);
      expect(mine, 'the pin is a gap against live Node (Node-race rows dropped)').not.toEqual(live);
    });
  }
});

/** The SDK's report of a run that exits on its own, its effects applied when it wrote files (unit 8b). */
const sdkExited = (output: string | null) => ({
  status: 'exited',
  worker: 'retained',
  effects: { applied: output === null ? 'no' : 'yes', persistence: 'flushed' },
  failure: null,
});

test.describe('unit 8b consumer rows vs Node (no-COI SDK)', () => {
  for (const p of CONSUMERS) {
    test(`${p.id} ${p.title}`, async ({ page }) => {
      test.setTimeout(300_000);
      // With its service worker, as the SDK runs: the no-COI child route needs it (C3).
      const rifty = await inSdk(page, p, [], true);
      const oracle = maskCounts(pinOf(await inNode(p)));
      expect(oracle, "Node's side").toEqual(nodePin(p.id, 'pipe'));
      // A run that exits as Node's does: the SDK's own report of it (pinned, not copied from rifty).
      const node = { ...oracle, ...sdkExited(oracle.output) };
      const pin = CONSUMER_PINS.sdk[p.id];
      expect(rifty).toEqual(pin?.outcome ?? node);
      expect(differingRows(node, rifty), 'differing keys = the pin’s owned keys').toEqual(
        Object.keys(pin?.rows ?? {}).sort(),
      );
    });
  }
});

for (const persistence of ['ephemeral', 'required'] as const) {
  test(`graceful-fs replacement preserves command status and files (${persistence})`, async ({
    page,
  }) => {
    const program = {
      id: 'c-retire',
      title: 'graceful-fs retirement',
      owners: [],
      source: `const fs = require('graceful-fs');
        fs.writeFileSync('out.txt', 'saved');
        console.log(fs.readFileSync('out.txt','utf8'));
        process.exitCode = 7;`,
    };
    const node = await inNode(program);
    expect(node.exitCode).toBe(7);
    const files = [...workspace(program)]
      .filter(
        ([path]) => path === programFile(program) || path.startsWith('node_modules/graceful-fs/'),
      )
      .map(([path, data]) => [path, new TextDecoder().decode(data)] as const);
    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, files, persistence, entry }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { persistence },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const [path, data] of files) await sandbox.fs.writeFile(`/app/${path}`, data);
          const events: string[] = [];
          sandbox.runtime.on((event: { type: string; reason?: string }) => {
            if (event.type === 'exit') events.push(`exit ${event.reason}`);
            if (event.type === 'ready') events.push('ready');
          });
          const project = sandbox.project({ root: '/app' });
          const first = await project.run(`node ${entry}`).completion;
          events.push('complete');
          const second = await project.run(
            `node -e "console.log(require('fs').readFileSync('out.txt','utf8'))"`,
          ).completion;
          return { events, first, second, backend: sandbox.vfs.backend };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, persistence, entry: programFile(program) },
    );
    const memory = persistence === 'ephemeral';
    expect(observed).toMatchObject({
      backend: memory ? 'memory' : 'opfs',
      events: ['exit reset', 'ready', 'complete'],
      first: {
        exitCode: node.exitCode,
        status: 'exited',
        stdout: node.stdout,
        stderr: node.stderr,
        worker: 'replaced',
        effects: { applied: 'yes', persistence: memory ? 'memory' : 'flushed' },
      },
      second: {
        exitCode: 0,
        status: 'exited',
        stdout: node.stdout,
        stderr: '',
        worker: 'retained',
      },
    });
  });
}
