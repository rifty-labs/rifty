/** Pure half of the no-COI build bench: recorded runs → the result file, result files → a table. */
import { median } from './aggregate.mjs';

export const ARTIFACTS = ['page', 'worker', 'child', 'sw'];
/** The same bytes by kind: the bundle's JS chunks, and the files the runtime reads (`.wasm`). */
const KINDS = ['js', 'nonJs'];
const KIND_LABELS = { js: 'JS', nonJs: 'non-JS' };
const PHASES = ['startSet', 'untilBuilt'];

function sumBytes(paths, files) {
  const sizes = paths.map((path) => files.get(path));
  return {
    min: sizes.reduce((sum, { body }) => sum + body.length, 0),
    gzip: sizes.reduce((sum, { gzip }) => sum + gzip.length, 0),
    files: paths,
  };
}

/** What ready waited for: asked for before it, less what runs a program, which it never awaits. */
export function startSetOf(beforeReady, files) {
  return beforeReady.filter(({ kind, path }) => kind !== 'rifty' || !files.get(path).runner);
}

/**
 * Bytes of one traced run. A file belongs to the realm that runs it. The page comes last: its CDP
 * session also reports the scripts of workers. What the child shares with the worker comes from the
 * HTTP cache: `childLoads`.
 */
export function accountBytes({ beforeReady, untilBuilt, loaded }, files) {
  const startSet = startSetOf(beforeReady, files);
  const ownerOf = (path) => {
    const owner = ['sw', 'worker', 'child', 'page'].find((realm) => loaded[realm].has(path));
    if (owner === undefined) throw new Error(`no realm asked for ${path}`);
    return owner;
  };
  const bytes = {};
  const groups = {};
  for (const [phase, log] of Object.entries({ startSet, untilBuilt })) {
    const paths = log.filter(({ kind }) => kind === 'rifty').map(({ path }) => path);
    const isJs = (path) => files.get(path).type === 'text/javascript';
    bytes[phase] = {
      total: sumBytes(paths, files),
      js: sumBytes(paths.filter(isJs), files),
      nonJs: sumBytes(
        paths.filter((path) => !isJs(path)),
        files,
      ),
    };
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
  const snapshot = untilBuilt.filter(({ kind }) => kind === 'snapshot');
  return {
    bytes,
    childLoads: sumBytes(
      [...loaded.child].filter((path) => files.has(path)),
      files,
    ),
    groups,
    npm: {
      requests: npm.length,
      // Not the metadata: it grows with every release of a package, whatever rifty does.
      tarballBytes: npm
        .filter(({ path }) => path.endsWith('.tgz'))
        .reduce((sum, entry) => sum + entry.bytes, 0),
    },
    // The embedder's data, like tarballs: apart from rifty's bytes.
    snapshotBytes: snapshot.reduce((sum, entry) => sum + entry.bytes, 0),
  };
}

/** Scenario name → record; a schema 1 file (install route only) reads as `install · <storage>`. */
export function scenariosOf(result) {
  const scenarios =
    result.scenarios ??
    Object.fromEntries(
      Object.entries(result.storages).map(([storage, record]) => [`install · ${storage}`, record]),
    );
  // A file from before ADR-0620 holds `beforeReady`: there ready awaited all it asked for.
  const startSet = ({ beforeReady, ...rest }) =>
    beforeReady === undefined ? rest : { startSet: beforeReady, ...rest };
  // Before schema 4 the bench served its bundle's JS only (any other path failed the run).
  const kinds = (bytes) =>
    Object.fromEntries(
      Object.entries(bytes).map(([phase, counted]) => [
        phase,
        counted.js === undefined
          ? { ...counted, js: counted.total, nonJs: { min: 0, gzip: 0, files: [] } }
          : counted,
      ]),
    );
  return Object.fromEntries(
    Object.entries(scenarios).map(([name, record]) => [
      name,
      { ...record, bytes: kinds(startSet(record.bytes)), groups: startSet(record.groups) },
    ]),
  );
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

/** Rows `{ name, value, text, range }` of one result; a delta is over `value`, `range` is its runs. */
function rowsOf(result) {
  const rows = [];
  const add = (name, value, text = KB(value), range = [value, value]) =>
    rows.push({ name, value, text, range });
  for (const [scenario, record] of Object.entries(scenariosOf(result))) {
    for (const phase of PHASES) {
      for (const part of ['total', ...KINDS, ...ARTIFACTS]) {
        const { min, gzip } = record.bytes[phase][part];
        const label = KIND_LABELS[part] ?? part;
        add(`${scenario} · ${phase} · ${label} · min KB`, min);
        add(`${scenario} · ${phase} · ${label} · gzip KB`, gzip);
      }
    }
    add(`${scenario} · child loads (HTTP cache included) · min KB`, record.childLoads.min);
    add(`${scenario} · npm tarballs · KB`, record.npm.tarballBytes);
    add(`${scenario} · dependency snapshot · KB`, record.snapshotBytes ?? 0);
    add(`${scenario} · dist files unlike Node's`, record.dist.length, String(record.dist.length));
    const measured = Object.values(record.samples).flat();
    if (measured.length === 0) continue; // `--runs 0`
    for (const [network, samples] of Object.entries(record.samples)) {
      for (const step of Object.keys(samples[0]?.time ?? {})) {
        const { median: middle, min, max } = summary(samples.map(({ time }) => time[step]));
        const text = `${middle.toFixed(0)} (${min.toFixed(0)}–${max.toFixed(0)})`;
        add(`${scenario} · ${network} · ${step}`, middle, text, [min, max]);
      }
      if (samples.length > 0 && samples[0].sentByReady !== undefined) {
        const sent = summary(samples.map(({ sentByReady }) => sentByReady));
        const text = `${KB(sent.median)} (${KB(sent.min)}–${KB(sent.max)})`;
        add(`${scenario} · ${network} · sent by ready · gzip KB`, sent.median, text, [
          sent.min,
          sent.max,
        ]);
      }
    }
    for (const moment of ['afterBoot', 'afterBuild']) {
      for (const realm of ['worker', 'page']) {
        for (const part of ['jsHeap', 'backing']) {
          const {
            median: middle,
            min,
            max,
          } = summary(measured.map(({ memory }) => memory[moment][realm][part]));
          const text = `${KB(middle)} (${KB(min)}–${KB(max)})`;
          add(`${scenario} · ${moment} · ${realm} ${part} KB`, middle, text, [min, max]);
        }
      }
    }
  }
  return rows;
}

function groupRows(base, head, scenario) {
  const of = (result) => scenariosOf(result)[scenario].groups;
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
  for (const [side, result] of single ? [['', head]] : Object.entries({ base, head })) {
    for (const [scenario, { esbuild, dist }] of Object.entries(scenariosOf(result))) {
      const where = [side, scenario].filter(Boolean).join(' · ');
      const size = (bytes) => (bytes === null ? 'absent' : `${bytes} B`);
      lines.push(
        `${where} · esbuild: ${esbuild === undefined ? 'not recorded' : `Node ${esbuild.node}, rifty ${esbuild.rifty}`}`,
        ...dist.map(
          ({ path, node, rifty }) =>
            `${where} · dist/${path}: Node ${size(node)}, rifty ${size(rifty)}`,
        ),
      );
    }
  }
  for (const [side, result] of single ? [['', head]] : Object.entries({ base, head })) {
    const { snapshot } = result;
    if (snapshot === undefined) continue;
    const where = side === '' ? '' : `${side} · `;
    lines.push(
      `${where}snapshot: ${snapshot.templateId} ${snapshot.snapshotId}, ${snapshot.profile}, ${snapshot.encoding} ${KB(snapshot.bytes)} KB`,
    );
  }
  // A scenario one side lacks has nothing to differ from: named, never compared against zero.
  const baseNames = Object.keys(scenariosOf(base));
  const headNames = Object.keys(scenariosOf(head));
  const names = baseNames.filter((name) => headNames.includes(name));
  for (const name of baseNames) if (!names.includes(name)) lines.push(`${name}: base only`);
  for (const name of headNames) if (!names.includes(name)) lines.push(`${name}: head only`);
  lines.push('');
  const headRows = new Map(rowsOf(head).map((row) => [row.name, row]));
  lines.push(
    table(
      single ? ['', label(head)] : ['', label(base), label(head), 'Δ', 'Δ %'],
      rowsOf(base).flatMap(({ name, value, text, range }) => {
        if (single) return [[name, text]];
        const other = headRows.get(name);
        if (other === undefined) return []; // times, when one side has none
        const measured = range[0] !== range[1] || other.range[0] !== other.range[1];
        if (measured && range[0] <= other.range[1] && other.range[0] <= range[1])
          return [[name, text, other.text, 'within spread', '']];
        const delta = other.value - value;
        const unit = /(?:Ms|Node's)$/u.test(name) ? delta.toFixed(0) : KB(delta);
        const share = value === 0 ? '' : signed(((delta / value) * 100).toFixed(1));
        return [[name, text, other.text, signed(unit), share]];
      }),
    ),
  );
  const weight = single ? ({ cells }) => cells[1] : ({ cells }) => Math.abs(cells[5]);
  for (const scenario of names) {
    const rows = groupRows(base, head, scenario).sort((a, b) => weight(b) - weight(a));
    lines.push(
      '',
      `${scenario} · min bytes by source group${single ? '' : ' (changed groups only)'}`,
      '',
      table(
        single
          ? ['group', 'before ready', 'until built']
          : ['group', 'before ready', 'head', 'Δ', 'until built', 'head', 'Δ'],
        rows.map(({ name, cells }) => [name, ...cells]),
      ),
    );
  }
  return lines.join('\n');
}
