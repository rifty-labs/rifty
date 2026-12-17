/** Pure half of the no-COI build bench: recorded runs → the result file, result files → a table. */
import { median } from './aggregate.mjs';

export const ARTIFACTS = ['page', 'worker', 'child', 'sw'];
const PHASES = ['beforeReady', 'untilBuilt'];

function sumBytes(paths, files) {
  const sizes = paths.map((path) => files.get(path));
  return {
    min: sizes.reduce((sum, { body }) => sum + body.length, 0),
    gzip: sizes.reduce((sum, { gzip }) => sum + gzip.length, 0),
    files: paths,
  };
}

/**
 * Bytes of one traced run. A file belongs to the first artifact that asked for it: what the child
 * takes from the HTTP cache costs the network nothing, so it is counted apart, as `childLoads`.
 */
export function accountBytes({ beforeReady, untilBuilt, loaded }, files) {
  const ownerOf = (path) => {
    const owner = ['sw', 'page', 'worker', 'child'].find((realm) => loaded[realm].has(path));
    if (owner === undefined) throw new Error(`no realm asked for ${path}`);
    return owner;
  };
  const bytes = {};
  const groups = {};
  for (const [phase, log] of Object.entries({ beforeReady, untilBuilt })) {
    const paths = log.filter(({ kind }) => kind === 'rifty').map(({ path }) => path);
    bytes[phase] = { total: sumBytes(paths, files) };
    groups[phase] = {};
    for (const artifact of ARTIFACTS) {
      const own = paths.filter((path) => ownerOf(path) === artifact);
      bytes[phase][artifact] = sumBytes(own, files);
      for (const path of own) {
        for (const [group, size] of Object.entries(files.get(path).groups())) {
          const key = `${artifact} ${group}`;
          groups[phase][key] = (groups[phase][key] ?? 0) + size;
        }
      }
    }
  }
  const npm = untilBuilt.filter(({ kind }) => kind === 'npm');
  return {
    bytes,
    childLoads: sumBytes(
      [...loaded.child].filter((path) => files.has(path)),
      files,
    ),
    groups,
    npm: { requests: npm.length, bytes: npm.reduce((sum, entry) => sum + entry.bytes, 0) },
  };
}

/** Every file that is not byte-equal, or exists on one side only. `node`/`rifty`: path → base64. */
export function distDifferences(node, rifty) {
  const size = (content) =>
    content === undefined ? null : Buffer.from(content, 'base64').byteLength;
  return [...new Set([...Object.keys(node), ...Object.keys(rifty)])]
    .sort()
    .filter((path) => node[path] !== rifty[path])
    .map((path) => ({ path, node: size(node[path]), rifty: size(rifty[path]) }));
}

const summary = (values) => ({
  median: median(values),
  min: Math.min(...values),
  max: Math.max(...values),
});
const KB = (bytes) => (bytes / 1000).toFixed(1);
const signed = (text) => (text.startsWith('-') ? text : `+${text}`);

/** Rows `{ name, value, text }` of one result file; `value` is what a delta is taken over. */
function rowsOf(result) {
  const rows = [];
  const add = (name, value, text = KB(value)) => rows.push({ name, value, text });
  for (const [storage, record] of Object.entries(result.storages)) {
    for (const phase of PHASES) {
      for (const artifact of ['total', ...ARTIFACTS]) {
        const { min, gzip } = record.bytes[phase][artifact];
        add(`${storage} · ${phase} · ${artifact} · min KB`, min);
        add(`${storage} · ${phase} · ${artifact} · gzip KB`, gzip);
      }
    }
    add(`${storage} · child loads (HTTP cache included) · min KB`, record.childLoads.min);
    add(`${storage} · npm packages · KB`, record.npm.bytes);
    add(`${storage} · dist files unlike Node's`, record.dist.length, String(record.dist.length));
    for (const [network, samples] of Object.entries(record.samples)) {
      for (const step of ['bootMs', 'installMs', 'buildMs']) {
        const { median: middle, min, max } = summary(samples.map(({ time }) => time[step]));
        const text = `${middle.toFixed(0)} (${min.toFixed(0)}–${max.toFixed(0)})`;
        add(`${storage} · ${network} · ${step}`, middle, text);
      }
    }
    const measured = Object.values(record.samples).flat();
    for (const moment of ['afterBoot', 'afterBuild']) {
      for (const realm of ['worker', 'page']) {
        for (const part of ['jsHeap', 'buffers']) {
          const {
            median: middle,
            min,
            max,
          } = summary(measured.map(({ memory }) => memory[moment][realm][part]));
          const text = `${KB(middle)} (${KB(min)}–${KB(max)})`;
          add(`${storage} · ${moment} · ${realm} ${part} KB`, middle, text);
        }
      }
    }
  }
  return rows;
}

function groupRows(base, head) {
  const of = (result) => Object.values(result.storages)[0].groups;
  const names = new Set([base, head].flatMap((r) => Object.keys(of(r).untilBuilt)));
  return [...names]
    .map((name) => ({
      name,
      cells: PHASES.flatMap((phase) => {
        const before = of(base)[phase][name] ?? 0;
        const after = of(head)[phase][name] ?? 0;
        return base === head ? [after] : [before, after, after - before];
      }),
    }))
    .filter(({ cells }) => base === head || cells[2] !== 0 || cells[5] !== 0);
}

const table = (header, rows) =>
  [header, header.map(() => '---'), ...rows].map((cells) => `| ${cells.join(' | ')} |`).join('\n');

/** One result → its numbers; two → base, head and the difference. */
export function renderReport(base, head = base) {
  for (const key of ['scenarioSha256', 'networks']) {
    if (JSON.stringify(base[key]) !== JSON.stringify(head[key]))
      throw new Error(`not comparable: ${key} differs`);
  }
  const single = base === head;
  const label = ({ gitSha, dirty }) => `${gitSha.slice(0, 9)}${dirty ? ' + local changes' : ''}`;
  const lines = [];
  if (JSON.stringify(base.environment) !== JSON.stringify(head.environment))
    lines.push('Different environments: times and memory are not comparable.', '');
  const headRows = new Map(rowsOf(head).map((row) => [row.name, row]));
  lines.push(
    table(
      single ? ['', label(head)] : ['', label(base), label(head), 'Δ', 'Δ %'],
      rowsOf(base).map(({ name, value, text }) => {
        if (single) return [name, text];
        const other = headRows.get(name);
        const delta = other.value - value;
        const unit = /(?:Ms|Node's)$/u.test(name) ? delta.toFixed(0) : KB(delta);
        const share = value === 0 ? '' : signed(((delta / value) * 100).toFixed(1));
        return [name, text, other.text, signed(unit), share];
      }),
    ),
  );
  const rows = groupRows(base, head);
  const weight = single ? ({ cells }) => cells[1] : ({ cells }) => Math.abs(cells[5]);
  rows.sort((a, b) => weight(b) - weight(a));
  lines.push(
    '',
    single ? 'Min bytes by source group' : 'Min bytes by source group (changed groups only)',
    '',
    table(
      single
        ? ['group', 'before ready', 'until built']
        : ['group', 'before ready', 'head', 'Δ', 'until built', 'head', 'Δ'],
      rows.map(({ name, cells }) => [name, ...cells]),
    ),
  );
  return lines.join('\n');
}
