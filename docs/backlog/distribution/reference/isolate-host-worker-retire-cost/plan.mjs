// Blocks in the order given, one consumer process each, in one hold (run.sh takes the lock):
//   node plan.mjs --variants <dir> --artifact <tar.gz> --out <dir> [--max-load 20] block…
// block = variant:seq:conc:calls[:idleMs], e.g. main:rotation:1:600 away:xlsx:1:150:30000.
// Before each block: load1 ≤ --max-load (waits ≤ 15 min). Appends <out>/blocks.jsonl. `--out` absent or empty;
// a failed block ends the plan, exit 1.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const here = fileURLToPath(new URL('.', import.meta.url));
const variants = arg('--variants');
const artifact = arg('--artifact');
const out = arg('--out');
const maxLoad = Number(arg('--max-load', 20));
const blocks = process.argv
  .slice(2)
  .filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));
if (existsSync(out) && readdirSync(out).length > 0)
  throw new Error(`${out} not empty: give a fresh --out`);
mkdirSync(out, { recursive: true });
for (const [k, block] of blocks.entries()) {
  const [variant, seq, conc, calls, idle = '0'] = block.split(':');
  const t0 = Date.now();
  while (loadavg()[0] > maxLoad) {
    if (Date.now() - t0 > 15 * 60_000)
      throw new Error(`load ${loadavg()[0]} > ${maxLoad} for 15 min`);
    spawnSync('sleep', ['10']);
  }
  const load0 = loadavg()[0];
  const dir = join(out, `${String(k).padStart(2, '0')}-${variant}-${seq}-c${conc}`);
  process.stderr.write(
    `[${new Date().toISOString()}] block ${k + 1}/${blocks.length} ${block}, load ${load0.toFixed(1)}\n`,
  );
  const r = spawnSync(
    process.execPath,
    [
      join(here, 'driver.mjs'),
      '--pkg',
      join(variants, variant),
      '--artifact',
      artifact,
      '--out',
      dir,
      '--seq',
      seq,
      '--conc',
      conc,
      '--calls',
      calls,
      '--idle-ms',
      idle,
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  appendFileSync(
    join(out, 'blocks.jsonl'),
    `${JSON.stringify({ k, of: blocks.length, block, dir, load0, load1: loadavg()[0], status: r.status, t0: Date.now() })}\n`,
  );
  if (r.status !== 0) {
    process.stderr.write(`block ${block} failed: ${r.status ?? r.signal}\n`);
    process.exit(1);
  }
}
process.stderr.write(`[${new Date().toISOString()}] plan done\n`);
