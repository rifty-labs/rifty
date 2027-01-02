// The table from <dir>/node-r*.jsonl (Node, N repeats), <dir>/node-version.txt and <dir>/rifty-<col>.jsonl.
// Usage: node table.mjs <dir> main [proto-p1]  → markdown on stdout, counts at the end.
import fs from 'node:fs';
import path from 'node:path';

const [dir, ...cols] = process.argv.slice(2);
const read = (f) =>
  fs
    .readFileSync(path.join(dir, f), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
const norm = (seen) => JSON.stringify([...seen].sort());

const node = new Map();
const repeats = fs.readdirSync(dir).filter((f) => /^node-r\d+\.jsonl$/.test(f));
for (const f of repeats)
  for (const { key, seen } of read(f)) {
    const set = node.get(key) ?? new Set();
    set.add(norm(seen));
    node.set(key, set);
  }
const rifty = cols.map((c) => new Map(read(`rifty-${c}.jsonl`).map((r) => [r.key, r.seen])));

const classify = (nodeSet, seen) => {
  if (nodeSet.has(norm(seen))) return 'match';
  const throws = seen.some((s) => s.startsWith('throw'));
  const nodeHas = [...nodeSet].every((v) => v !== '[]' && !v.includes('"throw'));
  if (seen.length === 0 && nodeHas) return 'silent-loss';
  if (throws) return 'differ-throw';
  if (seen.length > 0 && nodeSet.has('[]') && nodeSet.size === 1) return 'differ-false';
  return 'differ';
};

const lines = [
  `Node ${fs.readFileSync(path.join(dir, 'node-version.txt'), 'utf8').trim()}, ${repeats.length} repeats (set of distinct outputs). Columns: ${cols.join(', ')}.`,
  '',
  `| target | api | edit | when | unanswered | Node | ${cols.join(' | ')} | ${cols.map((c) => `class ${c}`).join(' | ')} |`,
  `|${'---|'.repeat(6 + 2 * cols.length)}`,
];
const counts = cols.map(() => ({}));
const changes = cols.map(() => ({
  changed: 0,
  asNode: 0,
  worse: 0,
  falseEvent: 0,
  lostVsMain: 0,
  detail: [],
}));
for (const [key] of rifty[0]) {
  const [target, api, edit, when, moment] = key.split('|');
  const nodeSet = node.get([target, api, edit, when].join('|'));
  const seens = rifty.map((m) => m.get(key));
  const classes = seens.map((s) => classify(nodeSet, s));
  classes.forEach((c, i) => {
    counts[i][c] = (counts[i][c] ?? 0) + 1;
  });
  const nodeEvents = new Set([...nodeSet].flatMap((v) => JSON.parse(v)));
  for (let i = 1; i < cols.length; i++) {
    const [a, b] = [seens[0], seens[i]];
    if (norm(a) === norm(b)) continue;
    const ch = changes[i];
    ch.changed++;
    const [ca, cb] = [classes[0], classes[i]];
    if (cb === 'match') ch.asNode++;
    if (ca === 'match' && cb !== 'match') ch.worse++;
    if (b.some((e) => !e.startsWith('throw') && !nodeEvents.has(e))) ch.falseEvent++;
    if (a.some((e) => !e.startsWith('throw')) && !b.some((e) => !e.startsWith('throw')))
      ch.lostVsMain++;
    ch.detail.push(
      `${key}: ${norm(a)} → ${norm(b)} (${ca} → ${cb}; Node ${[...nodeSet].join(' / ')})`,
    );
  }
  lines.push(
    `| ${target} | ${api} | ${edit} | ${when} | ${moment} | ${[...nodeSet].join(' / ')} | ${seens.map((s) => norm(s)).join(' | ')} | ${classes.join(' | ')} |`,
  );
}
lines.push(
  '',
  '## Counts (silent-loss: Node told something in every repeat, rifty nothing and no throw; differ-throw: rifty threw; match: rifty = one Node repeat)',
);
cols.forEach((c, i) => lines.push(`- ${c}: ${JSON.stringify(counts[i])}`));
for (let i = 1; i < cols.length; i++) {
  const ch = changes[i];
  lines.push(
    '',
    `## ${cols[0]} → ${cols[i]}`,
    `changed ${ch.changed}, became as Node ${ch.asNode}, worse than ${cols[0]} (was match) ${ch.worse}, false event (no Node repeat has it) ${ch.falseEvent}, ${cols[0]} told an event and ${cols[i]} none ${ch.lostVsMain}`,
    '',
    ...ch.detail.map((d) => `- ${d}`),
  );
}
console.log(lines.join('\n'));
