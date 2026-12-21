// One probed consumer process (spawned by `probe.mjs`): the public API only — `registerTemplate`,
// `createSandbox`, `exec` — over the built package, one sandbox per row, rows interleaved, n
// warm rounds after `--warm` uncounted ones. Levels: `plain` (nothing hooked anywhere), `shim`
// (worker preload + isolated-vm shim + consumer hooks, guest untouched), `light` (+ the guest's
// require categories), `full` (+ every layered FS method). Writes `<out>/execs.json`.
import childProcess from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { ROWS } from './rows.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const pkg = arg('--pkg');
const out = arg('--out');
const level = arg('--level', 'plain');
const n = Number(arg('--n', 30));
const warm = Number(arg('--warm', 2));
const artifactPath = arg('--artifact');
const rowNames = arg('--rows', ROWS.map((r) => r.name).join(',')).split(',');
const rows = rowNames.map((name) => ROWS.find((r) => r.name === name) ?? fail(`no row ${name}`));
function fail(message) {
  throw new Error(message);
}

const now = () => Number(process.hrtime.bigint()) / 1e6;
const events = [];
const emit = (call, ev, extra) => events.push({ p: 'c', call, ev, t: now(), ...extra });
globalThis.__probeConsumer = { emit, now };

if (level !== 'plain') {
  const preload = new URL(
    `./worker-preload.mjs?dir=${encodeURIComponent(out)}&level=${level}`,
    import.meta.url,
  ).href;
  // The consumer's codec: the state's encode before the request, its decode after the run.
  registerHooks({
    load(url, context, next) {
      if (!url.endsWith('/dist/codec.js')) return next(url, context);
      const realUrl = JSON.stringify(`${url}?real`);
      const source = `import * as real from ${realUrl};
export * from ${realUrl};
const span = (ev, fn) => {
  const { emit, now } = globalThis.__probeConsumer;
  const t0 = now();
  try { return fn(); } finally { emit(undefined, ev, { t0, t1: now() }); }
};
export function writeLayeredState(...a) { return span('enc', () => real.writeLayeredState(...a)); }
export function decodeLayeredState(...a) { return span('dec', () => real.decodeLayeredState(...a)); }
`;
      return { format: 'module', source, shortCircuit: true };
    },
  });
  const instrument = (child) => {
    const stdin = child.stdin;
    const write = stdin.write;
    stdin.write = function (chunk, encoding, cb) {
      if (chunk instanceof Uint8Array && chunk[0] === 0x7b) {
        const text = Buffer.from(
          chunk.buffer,
          chunk.byteOffset,
          Math.min(256, chunk.byteLength),
        ).toString('latin1');
        const m = /^\{"type":"run"[^}]*?"call":(\d+)/.exec(text);
        if (m) emit(Number(m[1]), 'h', { pid: child.pid });
      }
      return write.call(this, chunk, encoding, cb);
    };
    // Frame heads on fd 3, beside the pool's own parser: when each call's exit frame arrived.
    let head = Buffer.alloc(0);
    let left = 0;
    child.stdio[3].on('data', (chunk) => {
      const t = now();
      let at = 0;
      while (at < chunk.length) {
        if (left > 0) {
          const k = Math.min(left, chunk.length - at);
          left -= k;
          at += k;
          continue;
        }
        const need = 9 - head.length;
        head = Buffer.concat([head, chunk.subarray(at, at + need)]);
        at += Math.min(need, chunk.length - at);
        if (head.length < 9) break;
        const len = head.readUInt32BE(0);
        const kind = head[4];
        const call = head.readUInt32BE(5);
        head = Buffer.alloc(0);
        if (kind === 2) emit(call, 'x', { t, pid: child.pid });
        if (kind === 5) emit(undefined, 'retire', { t, pid: child.pid });
        left = len;
      }
    });
  };
  const spawn = childProcess.spawn;
  childProcess.spawn = function (command, args, options, ...rest) {
    const entry = Array.isArray(args)
      ? args.findIndex((a) => String(a).endsWith('dist/child.js'))
      : -1;
    if (entry < 0) return spawn.call(this, command, args, options, ...rest);
    const t0 = now();
    const child = spawn.call(
      this,
      command,
      [...args.slice(0, entry), '--import', preload, ...args.slice(entry)],
      options,
    );
    emit(undefined, 'spawn', { t0, t1: now(), pid: child.pid });
    instrument(child);
    return child;
  };
  syncBuiltinESMExports();
}

const { createSandbox, registerTemplate } = await import(join(pkg, 'dist/index.js'));
const artifact = readFileSync(artifactPath);
const tRegister = now();
const template = await registerTemplate(artifact);
// The template build: the consumer's main thread, codec load included (once per process).
const register = now() - tRegister;
const gens = join(pkg, 'tests/fixtures/template');
const boxes = [];
for (const row of rows) {
  const sb = await createSandbox({ template });
  const text = row.gen === undefined ? row.source : readFileSync(join(gens, row.gen), 'utf8');
  await sb.writeFile(`/workspace/${row.file}`, text);
  boxes.push({ row, sb });
}
const execs = [];
const load0 = loadavg();
const t0All = now();
for (let round = -warm; round < n; round++) {
  for (let j = 0; j < boxes.length; j++) {
    // Rows rotate: each row runs after every other row as often.
    const { row, sb } = boxes[(j + Math.max(round, 0)) % boxes.length];
    emit(undefined, 'exec', { row: row.name });
    const t0 = now();
    const r = await sb.exec(row.file, { args: row.args ?? [] });
    const t1 = now();
    const ok = r.exitCode === 0 && r.stateRefused === undefined && r.termination === undefined;
    if (!ok)
      throw new Error(
        `${row.name}: exit ${r.exitCode} ${r.stateRefused ?? ''} ${r.termination ?? ''} ${r.stderr ?? ''}`,
      );
    if (round >= 0) execs.push({ row: row.name, round, t0, t1 });
  }
}
const took = now() - t0All;
const load1 = loadavg();
await Promise.all(boxes.map(({ sb }) => sb.destroy()));

// Worker events: by call, a call found by its `in` event inside the exec's window (one exec at a time).
const worker = [];
for (const f of readdirSync(out).filter((f) => f.startsWith('worker-')))
  for (const line of readFileSync(join(out, f), 'utf8').split('\n'))
    if (line !== '') worker.push(JSON.parse(line));
writeFileSync(
  join(out, 'execs.json'),
  JSON.stringify({
    level,
    n,
    warm,
    rows: rowNames,
    load: [load0, load1],
    took,
    register,
    execs,
    consumer: events,
    worker,
  }),
);
process.exit(0);
