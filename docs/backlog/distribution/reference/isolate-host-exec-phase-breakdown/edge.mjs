// One consumer process, public API only, nothing hooked: the first `exec` of the process (a fresh
// worker: spawn, the template's pack sent, the run), then 4 sandboxes' `exec`s at once (pdf, xlsx,
// docx, pptx; one round uncounted, then --rounds counted). Prints one JSON line.
//   node edge.mjs --pkg DIR --artifact template.tar.gz [--rounds 3]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROWS } from './rows.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const pkg = arg('--pkg');
const rounds = Number(arg('--rounds', 3));
const now = () => Number(process.hrtime.bigint()) / 1e6;
const { createSandbox, registerTemplate } = await import(join(pkg, 'dist/index.js'));
const t0 = now();
const template = await registerTemplate(readFileSync(arg('--artifact')));
const register = now() - t0;
const gens = join(pkg, 'tests/fixtures/template');
const rows = ['pdf (pdf-lib)', 'xlsx (exceljs)', 'docx (docx)', 'pptx (pptxgenjs)'].map((n) =>
  ROWS.find((r) => r.name === n),
);
const box = async (row) => {
  const sb = await createSandbox({ template });
  await sb.writeFile(`/workspace/${row.file}`, readFileSync(join(gens, row.gen), 'utf8'));
  return { row, sb };
};
const run = async ({ row, sb }) => {
  const t = now();
  const r = await sb.exec(row.file, { args: row.args });
  if (r.exitCode !== 0 || r.termination !== undefined || r.stateRefused !== undefined)
    throw new Error(`${row.name}: exit ${r.exitCode} ${r.termination ?? ''} ${r.stderr}`);
  return now() - t;
};
const first = await box(rows[0]);
const firstExec = await run(first);
await first.sb.destroy();
const boxes = await Promise.all(rows.map(box));
const four = [];
for (let round = -1; round < rounds; round++) {
  const t = now();
  const each = await Promise.all(boxes.map(run));
  if (round >= 0) four.push({ wall: now() - t, each });
}
await Promise.all(boxes.map(({ sb }) => sb.destroy()));
console.log(JSON.stringify({ register, firstExec, four }));
