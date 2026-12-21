// Real Node's cost of the same programs, as reference. Run from packages/isolate-host (the
// libraries resolve from its node_modules, the versions its package.json pins).
//   fresh: a new `node` per sample: `require(lib)` timed inside it; a document row also times the
//          generator's own work (to its process 'exit'); the process's whole wall from the parent.
//   warm:  one process; `require(lib)` once, then per sample every `require.cache` entry deleted
//          and `require(lib)` again (V8's in-isolate compilation cache may still serve its scripts).
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const main = process.argv[1] === fileURLToPath(import.meta.url);
const [mode, lib, gen, outFile] = main ? process.argv.slice(2) : [];
const now = () => Number(process.hrtime.bigint()) / 1e6;

if (mode === 'one') {
  // Inside a fresh process: what one sample measures.
  const require = createRequire(join(process.cwd(), 'x.cjs'));
  const t0 = now();
  const startedAt = process.uptime() * 1000;
  if (lib !== '') require(lib);
  const t1 = now();
  if (gen !== undefined && gen !== '') {
    process.argv = [process.argv[0], gen, outFile];
    process.on('exit', () => {
      process.stdout.write(
        `${JSON.stringify({ startedAt, require: t1 - t0, work: now() - t1 })}\n`,
      );
    });
    require(gen);
  } else process.stdout.write(`${JSON.stringify({ startedAt, require: t1 - t0 })}\n`);
} else if (mode === 'warm') {
  const require = createRequire(join(process.cwd(), 'x.cjs'));
  const n = Number(gen);
  const first0 = now();
  require(lib);
  const first = now() - first0;
  const xs = [];
  for (let i = 0; i < n; i++) {
    for (const key of Object.keys(require.cache)) delete require.cache[key];
    const t0 = now();
    require(lib);
    xs.push(now() - t0);
  }
  process.stdout.write(`${JSON.stringify({ first, warm: xs })}\n`);
}

/** From the probe: `n` fresh samples of a row, and a warm series for a library. */
export function nodeReference(pkg, row, n, tmp) {
  const self = fileURLToPath(import.meta.url);
  const fresh = [];
  for (let i = 0; i < n; i++) {
    const args = [self, 'one', row.lib ?? ''];
    if (row.gen !== undefined)
      args.push(join(pkg, 'tests/fixtures/template', row.gen), join(tmp, `node-${row.args[0]}`));
    const t0 = now();
    const r = spawnSync(process.execPath, args, { cwd: pkg, encoding: 'utf8' });
    const wall = now() - t0;
    if (r.status !== 0) throw new Error(`node reference ${row.name}: ${r.stderr}`);
    fresh.push({ wall, ...JSON.parse(r.stdout.trim().split('\n').pop()) });
  }
  let warm;
  if (row.lib !== undefined && row.gen === undefined) {
    const r = spawnSync(process.execPath, [self, 'warm', row.lib, String(n)], {
      cwd: pkg,
      encoding: 'utf8',
    });
    if (r.status !== 0) throw new Error(`node warm ${row.name}: ${r.stderr}`);
    warm = JSON.parse(r.stdout.trim());
  }
  return { fresh, warm };
}
