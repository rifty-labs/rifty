/**
 * COI Workbench stream-object inventory & 2-column blocking host-specific operation tables (PR-1
 * of the browser `node:stream` core cut):
 *
 * 1. Classification of all live-Node stream entries + browser/runtime objects + Workbench's
 *    file-backed `process.stdout` (`process-file-stdout.ts`).
 * 2. Blocking CI gate asserts two columns (`live Node v24.16.0` | `Workbench today`) for
 *    Workbench's host-specific objects:
 *      - Node `stream/web.{ReadableStream,WritableStream,TransformStream,CompressionStream,DecompressionStream}`
 *      - Workbench file-backed `process.stdout` (`node … > out`, `process-file-stdout.ts`)
 *      - Workbench kernel `worker-stdin-writer` (`child_process.spawn('node', …).stdin`)
 *    Other `core` instances have no rows here, owner `runtime-js/stream-core-node-sources`.
 * 3. On-demand 3rd-column planning table (`Node core 8a over Workbench today`) is NOT asserted in
 *    CI and excludes `core`-class objects (`process.stdout (file)` and `child.stdin`, which switch
 *    onto Node's `Writable` during wiring, by the same rule as `IncomingMessage`/`zlib.Gzip`):
 *      GENERATE_CORE_PLAN=1 RIFTY_PLAYGROUND_PORT=5741 pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/stream-objects.spec.ts
 *
 * COI Wasm ceiling (`docs/backlog/kernel/coi-page-wasm-out-of-memory-after-many-children.md`):
 * each test group opens a fresh page and stays well under 30 spawns per page.
 *
 * Pin regeneration (never hand-edited):
 *   UPDATE_PINS=1 RIFTY_PLAYGROUND_PORT=5741 pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/stream-objects.spec.ts
 */
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from '@playwright/test';
import {
  type CorePlanCell,
  type OpCellPin,
  buildCorePlanFile,
  forbidden,
  mergeMonotonicPins,
  outcome,
} from '../integration/browser-stream-objects/analysis.ts';
import inprocOps from '../integration/browser-stream-objects/inproc-ops.json' with { type: 'json' };
import {
  heldWrites,
  responseProgram,
  responseRows,
} from '../integration/browser-stream-objects/response.ts';
import { socketObjects } from '../integration/browser-stream-objects/socket-ops.ts';
import { webStreamProgram } from '../integration/browser-stream-objects/web.ts';
import { outsideOrigin } from '../outside-origin.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import { runNodeOracle } from './fixtures/message-port-ref-cases.ts';
import recordedOps from './stream-object-ops.json' with { type: 'json' };
import recordedClasses from './stream-objects.json' with { type: 'json' };

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../..');
const SHARED = join(here, '../integration/browser-stream-objects');
const CLASSIFY_TEXT = readFileSync(join(SHARED, 'classify.cjs'), 'utf8');
const OPS_TEXT = readFileSync(join(SHARED, 'ops.cjs'), 'utf8');
const UPDATE_PINS = process.env.UPDATE_PINS === '1';
const GENERATE_CORE_PLAN = process.env.GENERATE_CORE_PLAN === '1';

const WB_CORE_PLAN_COMMAND =
  'GENERATE_CORE_PLAN=1 pnpm exec playwright test --config playwright.browser-unit.config.ts tests/browser-unit/stream-objects.spec.ts';

const WB_EXCLUDED_CORE_OBJECTS = [
  'process.stdout (file) (`process-file-stdout.ts` — classified `core`, `Writable`)',
  'child.stdin (worker-stdin-writer) (`worker-stdin-writer.ts` — classified `core`, `Duplex`)',
  'http.IncomingMessage / IncomingMessageFromFetch / zlib.Gzip (classified `core`)',
] as const;

const FILE_STDOUT_CLASSIFY = `
const fs = require('node:fs');
const s = require('node:stream');
const v = process.stdout;
const isCore = typeof v === 'object' && v !== null && (v instanceof s || v instanceof s.Readable || v instanceof s.Writable);
fs.writeFileSync('file-stdout-class.txt', isCore ? 'core' : 'other ' + (v?.constructor?.name ?? typeof v));
`;

const WORKBENCH_OP_OWNERS: Readonly<Record<string, string>> = {
  'stream/web.ReadableStream': 'ADR-0613',
  'stream/web.WritableStream': 'ADR-0613',
  'stream/web.TransformStream': 'ADR-0613',
  'stream/web.CompressionStream': 'ADR-0613',
  'stream/web.DecompressionStream': 'ADR-0613',
  'process.stdout (file)': 'runtime-js/stream-core-node-sources',
  'child.stdin (worker-stdin-writer)': 'runtime-js/stream-core-node-sources',
};

/**
 * Every `other`-classified entry in `stream-objects.json` is either measured directly in this
 * Workbench spec (`stream/web.*`) or uses the exact same JS factory already measured across all 26
 * operations in `tests/integration/browser-stream-objects.test.ts` (asserted in the classify test
 * so no Workbench `other` object can slip through undocumented).
 */
const WORKBENCH_OTHER_COVERAGE: Readonly<Record<string, string>> = {
  'stream/web ReadableStream': 'measured here (Node WHATWG ReadableStream)',
  "new Blob(['hi']).stream()":
    'returns Node WHATWG ReadableStream (measured here via `stream/web.ReadableStream`)',
  'new Request(…).body':
    'returns Node WHATWG ReadableStream (measured here via `stream/web.ReadableStream`)',
  'new Response(…).body':
    'returns Node WHATWG ReadableStream (measured here via `stream/web.ReadableStream`)',
  'stream/web WritableStream': 'measured here (Node WHATWG WritableStream)',
  'stream/web TransformStream': 'measured here (Node WHATWG TransformStream)',
  'stream/web TextEncoderStream':
    'identical 26-op behavior to TransformStream (measured here via `stream/web.TransformStream`)',
  'stream/web TextDecoderStream':
    'identical 26-op behavior to TransformStream (measured here via `stream/web.TransformStream`)',
  'stream/web CompressionStream': 'measured here (Node WHATWG CompressionStream)',
  'stream/web DecompressionStream': 'measured here (Node WHATWG DecompressionStream)',
  'crypto Hash': 'shared factory — measured in-process (`crypto.Hash`)',
  "crypto.createHash('sha256')": 'shared factory — measured in-process (`crypto.Hash`)',
  'crypto Hmac': 'shared factory — measured in-process (`crypto.Hmac`)',
  "crypto.createHmac('sha256', 'k')": 'shared factory — measured in-process (`crypto.Hmac`)',
  'http ServerResponse': 'shared factory — measured in-process (`http.ServerResponse`)',
  'http.createServer() res': 'shared factory — measured in-process (`http.ServerResponse`)',
  'http.request(…)': 'shared factory — measured in-process (`http.ClientRequest`)',
  'https.request(…)': 'shared factory — measured in-process (`http.ClientRequest`)',
};

const [OPS_LIST] = JSON.parse(
  spawnSync(process.execPath, [join(SHARED, 'ops.cjs'), 'list'], { encoding: 'utf8' }).stdout,
) as [string[], string[]];

function gitHeadSha(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
}

function parseTagJson<T>(stdout: string, tag: string): T {
  const prefix = `@@${tag} `;
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith(prefix));
  if (line === undefined) {
    throw new Error(`missing ${prefix} in:\n${stdout.slice(0, 800)}`);
  }
  return JSON.parse(line.slice(prefix.length)) as T;
}

function parseOpLine(text: string, cell: string): string {
  const prefix = `@@${cell} => `;
  const line = text.split(/\r?\n/).find((l) => l.startsWith(prefix));
  return line === undefined ? 'no line' : line.slice(prefix.length);
}

function nodeEntries(): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'wb-bso-list-'));
  writeFileSync(join(dir, 'classify.cjs'), CLASSIFY_TEXT);
  try {
    const r = spawnSync(process.execPath, ['classify.cjs', 'list'], {
      cwd: dir,
      encoding: 'utf8',
    });
    return parseTagJson<string[]>(r.stdout, 'LIST');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function nodeBatchOps(name: string): Promise<Record<string, string>> {
  const dir = mkdtempSync(join(tmpdir(), 'wb-bso-node-batch-'));
  writeFileSync(join(dir, 'ops.cjs'), OPS_TEXT);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['ops.cjs', 'batch', name, '--out=batch.txt'], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const out = readFileSync(join(dir, 'batch.txt'), 'utf8');
        if (code !== 0 && !out.includes('@@BATCH ')) {
          reject(new Error(`node batch ${name} failed: ${stderr}`));
          return;
        }
        resolve(parseTagJson<Record<string, string>>(out, 'BATCH'));
      } catch (e) {
        reject(e);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });
}

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

function nodeFileStdoutOp(op: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'wb-bso-node-fso-'));
  writeFileSync(join(dir, 'ops.cjs'), OPS_TEXT);
  return new Promise((resolve) => {
    execFile(
      'sh',
      [
        '-c',
        `${quote(process.execPath)} ops.cjs ${quote(op)} process.stdout --out=res.txt > out.txt`,
      ],
      { cwd: dir, timeout: 15_000 },
      () => {
        let out = 'no line';
        try {
          out = parseOpLine(readFileSync(join(dir, 'res.txt'), 'utf8'), `${op} process.stdout`);
        } catch {}
        rmSync(dir, { recursive: true, force: true });
        resolve(out);
      },
    );
  });
}

async function nodeFileStdoutAll(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const queue = [...OPS_LIST];
  const worker = async (): Promise<void> => {
    for (let op = queue.shift(); op !== undefined; op = queue.shift()) {
      out[op] = await nodeFileStdoutOp(op);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return out;
}

async function bootWithFiles(
  page: Page,
  workspaceId: string,
  files: Record<string, string>,
  entryPath = '/ops.cjs',
): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId,
    persistence: 'ephemeral',
    plan: {
      kind: 'node-cli',
      id: 'scratch',
      starterId: 'stream-objects',
      templateId: 'browser-unit:stream-objects',
      files: {
        '/package.json': '{"name":"stream-objects","private":true}',
        ...files,
      },
      firstMaterialization: { kind: 'install' },
      entryPath,
    },
  });
}

async function writeGuestFile(page: Page, path: string, text: string): Promise<void> {
  await page.evaluate(
    async ({ fixtureUrl, path, text }) => {
      const fixture = await import(/* @vite-ignore */ fixtureUrl);
      await fixture.writeProjectText(path, text);
    },
    { fixtureUrl: sealedWorkbenchFixtureUrl, path, text },
  );
}

function mergePinFile(filePath: string, updates: Record<string, OpCellPin>): void {
  let existing: Record<string, OpCellPin> = {};
  try {
    existing = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, OpCellPin>;
  } catch {}
  const merged = mergeMonotonicPins(existing, updates);
  writeFileSync(filePath, `${JSON.stringify(merged, null, 2)}\n`);
}

function assertObjectCells(
  label: string,
  nodeMap: Record<string, string>,
  todayMap: Record<string, string>,
): void {
  const owner = WORKBENCH_OP_OWNERS[label] ?? 'UNOWNED';
  const built: Record<string, OpCellPin> = {};
  for (const op of OPS_LIST) {
    const cell = `${op} ${label}`;
    const n = nodeMap[op] ?? 'no line';
    const t = todayMap[op] ?? 'no line';
    expect(n, `${cell} node`).not.toBe('no line');
    expect(t, `${cell} today`).not.toBe('no line');
    const tf = forbidden(n, t);
    built[cell] = {
      node: n,
      today: t,
      owner,
      ...(tf !== undefined ? { todayForbidden: tf } : {}),
    };
  }
  if (UPDATE_PINS) {
    mergePinFile(join(here, 'stream-object-ops.json'), built);
    return;
  }
  if (GENERATE_CORE_PLAN) return;
  const pins = recordedOps as Readonly<Record<string, OpCellPin>>;
  const diffs: Record<string, unknown> = {};
  for (const [cell, actual] of Object.entries(built)) {
    const pin = pins[cell];
    if (
      pin === undefined ||
      actual.node !== pin.node ||
      actual.today !== pin.today ||
      actual.todayForbidden !== pin.todayForbidden ||
      pin.owner !== owner
    ) {
      diffs[cell] = { actual, pin };
    }
  }
  expect(diffs).toEqual({});
}

test('a worker child uses its own HTTP stream core', async ({ page }) => {
  const program = readFileSync(join(SHARED, 'child-identity.cjs'), 'utf8');
  const oracle = await runNodeOracle(program);
  expect(oracle.stdout.trim()).toBe('CHILD HTTP true');
  await bootWithFiles(page, 'bu-child-stream', { '/main.cjs': program }, '/main.cjs');
  try {
    const run = await execLine(page, 'node main.cjs');
    expect(run.exit, run.out).toBe(0);
    expect(run.out.trim()).toContain(oracle.stdout.trim());
  } finally {
    await closeOwner(page);
  }
});

test('ServerResponse backpressure and premature close vs Node', async ({ page }) => {
  const program = responseProgram();
  const oracle = responseRows((await runNodeOracle(program)).stdout);
  expect(oracle.at(-1)).toBe('FLOW done');
  await bootWithFiles(
    page,
    'bu-stream-objects-response',
    { '/response.cjs': program },
    '/response.cjs',
  );
  try {
    const run = await execLine(page, 'node response.cjs');
    expect(run.exit, run.out).toBe(0);
    expect(heldWrites(run.out)).toEqual(['HELD 2', 'HELD 2']);
    expect(responseRows(run.out)).toEqual(oracle);
  } finally {
    await closeOwner(page);
  }
});

test('COI Workbench: classifies all live-Node stream entries + runtime objects + file stdout', async ({
  page,
}) => {
  test.setTimeout(180_000);
  if (GENERATE_CORE_PLAN) return;
  const entries = nodeEntries();
  await bootWithFiles(
    page,
    'bu-stream-objects-classify',
    {
      '/classify.cjs': CLASSIFY_TEXT,
      '/entries.json': JSON.stringify(entries),
      '/run-classify.cjs': `
      const fs = require('node:fs');
      const entries = JSON.parse(fs.readFileSync('entries.json', 'utf8'));
      process.argv = [process.argv[0], 'classify.cjs', 'classify', ...entries];
      require('./classify.cjs');
    `,
      '/file-stdout-classify.cjs': FILE_STDOUT_CLASSIFY,
    },
    '/run-classify.cjs',
  );
  try {
    const r = await execLine(page, 'node run-classify.cjs');
    expect(r.exit, r.out).toBe(0);
    const meta = parseTagJson<{ legacyStreamChain: boolean }>(r.out, 'META');
    expect(meta.legacyStreamChain).toBe(true);
    const classified = parseTagJson<Record<string, string>>(r.out, 'CLASSIFY');

    const rFile = await execLine(page, 'node file-stdout-classify.cjs > out.txt');
    expect(rFile.exit, rFile.out).toBe(0);
    const fileClass = await readOwnerFile(page, '/scratch/file-stdout-class.txt');
    expect(fileClass.ok, fileClass.error).toBe(true);
    classified['process.stdout (file)'] = fileClass.text.trim();

    const sorted = Object.fromEntries(
      Object.entries(classified).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    if (UPDATE_PINS) {
      writeFileSync(join(here, 'stream-objects.json'), `${JSON.stringify(sorted, null, 2)}\n`);
    } else {
      expect(sorted).toEqual(recordedClasses);
    }

    const others = Object.keys(sorted)
      .filter((k) => sorted[k]?.startsWith('other '))
      .sort();
    expect(others).toEqual(Object.keys(WORKBENCH_OTHER_COVERAGE).sort());
  } finally {
    await closeOwner(page);
  }
});

test('COI Workbench: Node WHATWG web streams × 26 ops (Node | today)', async ({ page }) => {
  test.setTimeout(180_000);
  const webObjects = [
    'stream/web.ReadableStream',
    'stream/web.WritableStream',
    'stream/web.TransformStream',
    'stream/web.CompressionStream',
    'stream/web.DecompressionStream',
  ] as const;
  const nodePromise = Promise.all(webObjects.map(async (o) => [o, await nodeBatchOps(o)] as const));

  await bootWithFiles(page, 'bu-stream-objects-web', {
    '/ops.cjs': OPS_TEXT,
  });
  if (GENERATE_CORE_PLAN) {
    const { buildGuestCoreBundle } = await import(
      '../integration/browser-stream-objects/guest-core-bundle.ts'
    );
    await writeGuestFile(page, '/scratch/guest-node-core.cjs', buildGuestCoreBundle());
  }
  const todayMaps: Record<string, Record<string, string>> = {};
  const coreMaps: Record<string, Record<string, string>> = {};
  try {
    for (const obj of webObjects) {
      const rToday = await execLine(page, `node ops.cjs batch ${obj} --out=today.txt`);
      expect(rToday.exit, rToday.out).toBe(0);
      const todayFile = await readOwnerFile(page, '/scratch/today.txt');
      expect(todayFile.ok, todayFile.error).toBe(true);
      todayMaps[obj] = parseTagJson<Record<string, string>>(todayFile.text, 'BATCH');

      if (GENERATE_CORE_PLAN) {
        const rCore = await execLine(
          page,
          `node ops.cjs batch ${obj} --core=./guest-node-core.cjs --out=core.txt`,
        );
        expect(rCore.exit, rCore.out).toBe(0);
        const coreFile = await readOwnerFile(page, '/scratch/core.txt');
        expect(coreFile.ok, coreFile.error).toBe(true);
        coreMaps[obj] = parseTagJson<Record<string, string>>(coreFile.text, 'BATCH');
      }
    }
  } finally {
    await closeOwner(page);
  }
  const nodeResults = Object.fromEntries(await nodePromise);
  const planCells: Record<string, CorePlanCell> = {};
  for (const obj of webObjects) {
    assertObjectCells(obj, nodeResults[obj]!, todayMaps[obj]!);
    if (GENERATE_CORE_PLAN) {
      const owner = WORKBENCH_OP_OWNERS[obj] ?? 'UNOWNED';
      for (const op of OPS_LIST) {
        const cell = `${op} ${obj}`;
        const n = nodeResults[obj]![op] ?? 'no line';
        const t = todayMaps[obj]![op] ?? 'no line';
        const c = coreMaps[obj]![op] ?? 'no line';
        const tf = forbidden(n, t);
        const cf = forbidden(n, c);
        const nOut = outcome(n);
        const tOut = outcome(t);
        const cOut = outcome(c);
        planCells[cell] = {
          node: n,
          today: t,
          core: c,
          owner,
          ...(tf !== undefined ? { todayForbidden: tf } : {}),
          ...(cf !== undefined ? { coreForbidden: cf } : {}),
          ...(tOut === nOut && cOut !== nOut ? { lost: true } : {}),
          ...(tOut !== nOut && cOut === nOut ? { gained: true } : {}),
        };
      }
    }
  }
  if (GENERATE_CORE_PLAN) {
    const plan = buildCorePlanFile({
      generatedAtHead: gitHeadSha(),
      host: 'coi-workbench',
      command: WB_CORE_PLAN_COMMAND,
      excludedEntries: WB_EXCLUDED_CORE_OBJECTS,
      cells: planCells,
    });
    writeFileSync(join(here, 'stream-object-core-plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
  }
});

test('COI Workbench: file-backed process.stdout × 26 ops (Node | today)', async ({ page }) => {
  test.setTimeout(180_000);
  if (GENERATE_CORE_PLAN) return;
  const nodePromise = nodeFileStdoutAll();
  const todayMap: Record<string, string> = {};

  await bootWithFiles(page, 'bu-stream-objects-fso-today', {
    '/ops.cjs': OPS_TEXT,
  });
  try {
    for (const op of OPS_LIST) {
      const r = await execLine(page, `node ops.cjs ${op} process.stdout --out=res.txt > out.txt`);
      expect(r.exit, `${op} today: ${r.out}`).toBe(0);
      const f = await readOwnerFile(page, '/scratch/res.txt');
      expect(f.ok, `${op} today: ${f.error}`).toBe(true);
      todayMap[op] = parseOpLine(f.text, `${op} process.stdout`);
    }
  } finally {
    await closeOwner(page);
  }

  assertObjectCells('process.stdout (file)', await nodePromise, todayMap);
});

test('COI Workbench: worker-stdin-writer (child.stdin) × 26 ops (Node | today)', async ({
  page,
}) => {
  test.setTimeout(180_000);
  if (GENERATE_CORE_PLAN) return;
  const nodePromise = nodeBatchOps('child.stdin');
  let todayMap: Record<string, string> = {};

  await bootWithFiles(page, 'bu-stream-objects-cstdin-today', {
    '/ops.cjs': OPS_TEXT,
  });
  try {
    const r = await execLine(page, 'node ops.cjs batch child.stdin --out=today.txt');
    expect(r.exit, r.out).toBe(0);
    const f = await readOwnerFile(page, '/scratch/today.txt');
    expect(f.ok, f.error).toBe(true);
    todayMap = parseTagJson<Record<string, string>>(f.text, 'BATCH');
  } finally {
    await closeOwner(page);
  }

  assertObjectCells('child.stdin (worker-stdin-writer)', await nodePromise, todayMap);
});

test('COI Workbench: socket operations and programs on the installed stream core', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const program = readFileSync(join(SHARED, 'socket-program.cjs'), 'utf8');
  const oracle = parseTagJson(
    execFileSync(process.execPath, [join(SHARED, 'socket-program.cjs')], {
      encoding: 'utf8',
      timeout: 15000,
    }),
    'SOCKET',
  );
  await bootWithFiles(page, 'bu-stream-objects-socket', {
    '/ops.cjs': OPS_TEXT,
    '/program.cjs': program,
  });
  try {
    const result = await execLine(page, 'node program.cjs');
    expect(result.exit, result.out).toBe(0);
    expect(parseTagJson(result.out, 'SOCKET')).toEqual(oracle);
    for (const name of socketObjects) {
      const path = `socket-${socketObjects.indexOf(name)}.txt`;
      const r = await execLine(page, `node ops.cjs batch "${name}" --out=${path}`);
      expect(r.exit, r.out).toBe(0);
      const file = await readOwnerFile(page, `/scratch/${path}`);
      expect(file.ok, file.error).toBe(true);
      const rows = parseTagJson<Record<string, string>>(file.text, 'BATCH');
      for (const op of OPS_LIST) {
        const cell = `${op} ${name}`;
        const pin = (inprocOps as Record<string, OpCellPin>)[cell]!;
        expect.soft(rows[op], cell).toBe(pin.today);
      }
    }
  } finally {
    await closeOwner(page);
  }
});

test('web stream lifecycle and transfers vs Node', async ({ page }) => {
  const source = webStreamProgram();
  const oracle = await runNodeOracle(source);
  expect(oracle.code, oracle.stderr).toBe(0);
  expect(oracle.stdout).toContain('WEB|');

  await bootWithFiles(page, 'bu-web-lifecycle', { '/ops.cjs': source });
  try {
    const result = await execLine(page, 'node ops.cjs');
    expect(result.exit, result.out).toBe(0);
    expect(result.out.replaceAll('\r', '')).toContain(oracle.stdout.trim());
  } finally {
    await closeOwner(page);
  }
});

test('same-realm child drains web compression before exiting', async ({ page }) => {
  const source = `
    const web = require('node:stream/web');
    const local = require('node:module').createRequire(process.argv[1]);
    const path = require('node:path').join(require('node:path').dirname(process.argv[1]), 'codec.cjs');
    require('node:fs').writeFileSync(path, 'module.exports = [CompressionStream, DecompressionStream]');
    const [Compress, Decompress] = local('./codec.cjs');
    const cs = new CompressionStream('gzip');
    const ds = new Decompress('gzip');
    const src = new ReadableStream({start(c) { c.enqueue(new Uint8Array(250000)); c.close(); }});
    new Response(src.pipeThrough(cs).pipeThrough(ds)).arrayBuffer().then(b =>
      console.log(JSON.stringify([cs instanceof web.CompressionStream, Compress === CompressionStream,
        ds instanceof globalThis.DecompressionStream, Decompress === web.DecompressionStream, b.byteLength])));
  `;
  const oracle = await runNodeOracle(source);
  expect(oracle.code, oracle.stderr).toBe(0);
  expect(oracle.stdout).toContain('250000');
  await expectChild(page, source, oracle);
});

test('same-realm child drains transferred reads after await and MessagePort delivery', async ({
  page,
}) => {
  const source = `
(async()=>{
  const make = () => {
    let i = 0;
    return new ReadableStream({pull(c){ if (i === 250) c.close(); else c.enqueue(i++); }});
  };
  const consume = async (r) => {
    let n=0;
    for await (const chunk of r) n++;
    return n;
  };
  await Promise.resolve();
  const src = make();
  const n = await consume(structuredClone(src, {transfer: [src]}));
  const {port1,port2} = new MessageChannel();
  const timeout = setTimeout(()=>console.error('missing message'),3000);
  port2.onmessage=async ({data})=>{
    clearTimeout(timeout);
    port1.close();
    port2.close();
    console.log(JSON.stringify([n,await consume(data)]));
  };
  const r=make();
  port1.postMessage(r,[r]);
})();
`;
  const oracle = await runNodeOracle(source);
  expect(oracle.code, oracle.stderr).toBe(0);
  expect(oracle.stdout.trim()).toBe('[250,250]');
  await expectChild(page, source, oracle);
});

async function expectChild(
  page: Page,
  source: string,
  oracle: Awaited<ReturnType<typeof runNodeOracle>>,
) {
  await page.goto('/unit-harness.html');
  const output = await page.evaluate(
    async ({ root, source }) => {
      const { spawnRuntime } = (await import(
        /* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`
      )) as typeof import('../../packages/runtime-js/src/host.ts');
      const runtime = spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
      });
      try {
        await runtime.fs.writeFile('/child.cjs', source);
        const done = new Promise<string>((resolve) =>
          runtime.on((event) => {
            if (event.type === 'stdout' && event.chunk.startsWith('child:')) resolve(event.chunk);
          }),
        );
        const result = await runtime.eval(`
        const child = require('node:child_process').spawn('node', ['/child.cjs']);
        let output = '';
        child.stdout.on('data', chunk => output += chunk);
        child.stderr.on('data', chunk => output += chunk);
        child.on('close', code => console.log('child:' + code + ':' + output.trim()));
        child.stdin.end();
      `);
        if (!result.ok) throw new Error(JSON.stringify(result));
        return await done;
      } finally {
        runtime.dispose();
      }
    },
    { root: process.cwd(), source },
  );
  expect(output.trim()).toBe(`child:${oracle.code}:${oracle.stdout.trim()}`);
}

test('same-realm child drains pending Blob and Fetch body reads', async ({ page }) => {
  const server = createServer((_, response) => {
    response.setHeader('access-control-allow-origin', '*');
    response.write('hello-');
    setTimeout(() => response.end('world'), 50);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/stream`;
    for (const [setup, expected] of [
      ['consume(new Blob([new Uint8Array(16777216)]).stream())', '16777216'],
      [`fetch('${url}').then(response=>consume(response.body))`, '11'],
    ] as const) {
      const program = `
        const {finished} = require('node:stream/promises');
        function consume(body) {
          const done = finished(body);
          (async()=>{
            let length=0;
            for await (const chunk of body) length += chunk.byteLength;
            await done;
            console.log(String(length));
          })();
        }
        ${setup};
      `;
      const oracle = await runNodeOracle(program);
      expect(oracle.code, oracle.stderr).toBe(0);
      expect(oracle.stdout.trim()).toBe(expected);
      await expectChild(page, program.replace(url, outsideOrigin(url)), oracle);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('same-realm child can exit with a full fetch queue after a partial read', async ({ page }) => {
  const source = `
    fetch('data:text/plain,' + 'x'.repeat(65537)).then(async res => {
      const reader = res.body.getReader({ mode: 'byob' });
      const { value } = await reader.read(new Uint8Array(1));
      console.log(String(value[0]));
    });
  `;
  const oracle = await runNodeOracle(source);
  expect(oracle.code, oracle.stderr).toBe(0);
  expect(oracle.stdout.trim()).toBe('120');
  await expectChild(page, source, oracle);
});
