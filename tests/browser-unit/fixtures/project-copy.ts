/**
 * Copies of an installed project's parts — {the project, `node_modules`, a package, the install record}
 * × {into a place named `node_modules`, another name, inside another project, over an installed one} ×
 * {`fs.cpSync`, `fs.cp`, `fs.promises.cp`, a walk by `copyFileSync`, a walk by streams, `cp -r`, `cp -a`,
 * `fs.cpSync` with a filter leaving the record out}. `cells()` gives the shell lines, `project-copy.cjs`
 * (`PROGRAM`) does and looks. The reference is Node 24.16.0 with GNU coreutils 9.4
 * (`project-copy.reference.txt`, printed by `project-copy-reference.ts`).
 */
import { readFileSync } from 'node:fs';

export const RECORD_NAME = '.rifty-install-stamp.json';
export const WHATS = ['project', 'node_modules', 'package', 'record'] as const;
export const WHERES = [
  'named node_modules',
  'other name',
  'inside another project',
  'over existing',
] as const;
export const WAYS = [
  'fs.cpSync',
  'fs.cp',
  'fs.promises.cp',
  'copyFileSync',
  'streams',
  'cp -r',
  'cp -a',
  'fs.cpSync filter-out-record',
] as const;

export const PROGRAM = String.raw`
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const REC = '.rifty-install-stamp.json';
const [, , op, ...a] = process.argv;
const isRec = (p) => p.endsWith('/node_modules/' + REC);
const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? [prefix + e.name + '/', ...walk(path.join(dir, e.name), prefix + e.name + '/')] : [prefix + e.name]);
const claims = (dir) => { const out = {}; const w = (d) => { let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
  for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) w(p); else if (isRec(p)) out[p] = fs.readFileSync(p).toString('base64'); } }; w(dir); return out; };
const bytes = (p) => { try { return fs.readFileSync(p).toString('base64'); } catch { return null; } };
const fail = (e) => (e.code || e.message) + (e.syscall ? ' ' + e.syscall : '');
async function userWalk(src, dst, file) {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink()) { try { fs.unlinkSync(dst); } catch {} fs.symlinkSync(fs.readlinkSync(src), dst); return; }
  if (!st.isDirectory()) return file(src, dst);
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src).sort()) await userWalk(path.join(src, name), path.join(dst, name), file);
}
const ways = {
  'fs.cpSync': (s, d) => fs.cpSync(s, d, { recursive: true }),
  'fs.cp': (s, d) => new Promise((res, rej) => fs.cp(s, d, { recursive: true }, (e) => (e ? rej(e) : res()))),
  'fs.promises.cp': (s, d) => fs.promises.cp(s, d, { recursive: true }),
  'copyFileSync': (s, d) => userWalk(s, d, (f, t) => fs.copyFileSync(f, t)),
  'streams': (s, d) => userWalk(s, d, (f, t) => pipeline(fs.createReadStream(f), fs.createWriteStream(t))),
  'fs.cpSync filter-out-record': (s, d) => fs.cpSync(s, d, { recursive: true, filter: (f) => !isRec(path.resolve(f)) }),
};
(async () => {
  if (op === 'snap') {
    const [C, P] = a;
    fs.writeFileSync(C + '/.snap.json', JSON.stringify({ claims: claims(C), p: bytes(P + '/node_modules/' + REC) }));
  } else if (op === 'copy') {
    const [way, s, d] = a;
    let r = 'ok';
    try { await ways[way](s, d); } catch (e) { r = fail(e); }
    console.log('RESULT ' + r);
  } else if (op === 'look') {
    const [s, d, C, P] = a;
    const raw = fs.readFileSync(C + '/.result', 'utf8').replaceAll('\r', '');
    const result = (raw.split('\n').find((t) => t.startsWith('RESULT ')) || 'RESULT ?').slice(7) + ((raw.match(/^cp: .*$/m) || [''])[0] ? ' [' + raw.match(/^cp: .*$/m)[0].slice(0, 120) + ']' : '');
    const snap = JSON.parse(fs.readFileSync(C + '/.snap.json', 'utf8'));
    const file = !fs.lstatSync(s).isDirectory();
    const all = file ? [''] : walk(s);
    const same = (name) => { try {
      const [x, y] = [s, d].map((r) => fs.lstatSync(name ? path.join(r, name) : r));
      if (x.isSymbolicLink() || x.isDirectory()) return x.isSymbolicLink() === y.isSymbolicLink() && x.isDirectory() === y.isDirectory();
      return fs.readFileSync(name ? path.join(s, name) : s).equals(fs.readFileSync(name ? path.join(d, name) : d));
    } catch { return false; } };
    const got = all.filter(same);
    const recs = all.filter((n) => isRec(n ? path.join(s, n) : s));
    const recAt = recs.length === 0 ? 'none in source' : recs.map((n) => (got.includes(n) ? 'copied' : bytes(n ? path.join(d, n) : d) === null ? 'absent' : 'other bytes')).join(',');
    const pNow = bytes(P + '/node_modules/' + REC);
    const now = claims(C);
    const q = C + '/q/node_modules/' + REC;
    const qBefore = snap.claims[q];
    const qState = qBefore === undefined ? 'n/a' : now[q] === qBefore ? 'same' : now[q] === undefined ? 'gone' : 'changed';
    const arrived = Object.keys(now).filter((p) => now[p] !== snap.claims[p] && !(p === q && qBefore !== undefined));
    const others = (names) => names.filter((n) => !recs.includes(n)).length;
    console.log('CELL ' + [result, others(got) + '/' + others(all) + ' non-record', 'record ' + recAt,
      'P record ' + (pNow === snap.p ? 'same' : pNow === null ? 'gone' : 'changed'), 'q record ' + qState,
      'record-named files arrived ' + (arrived.length ? arrived.map((p) => path.relative(C, p)).join(',') : 'none')].join('; '));
  }
})();
`;

export interface Cell {
  readonly name: string;
  readonly line: string;
}

/** `P`: the installed project; `base`: a fresh directory root; `pkg`: a package of P's tree. */
export function cells(
  P: string,
  base: string,
  pkg: string,
  install: (dir: string) => string,
): Cell[] {
  const out: Cell[] = [];
  let i = 0;
  for (const what of WHATS) {
    const src = {
      project: P,
      node_modules: `${P}/node_modules`,
      package: `${P}/node_modules/${pkg}`,
      record: `${P}/node_modules/${RECORD_NAME}`,
    }[what];
    const file = what === 'record';
    for (const where of WHERES) {
      for (const way of WAYS) {
        if (file && way === 'fs.cpSync filter-out-record') continue;
        const C = `${base}/${i++}`;
        const q = `${C}/q`;
        const prep: string[] = [`mkdir -p ${C}`];
        let dst: string;
        let merge = false;
        if (where === 'named node_modules') {
          if (file) prep.push(`mkdir -p ${C}/node_modules`);
          dst = file ? `${C}/node_modules/${RECORD_NAME}` : `${C}/node_modules`;
        } else if (where === 'other name') {
          dst = file ? `${C}/copy.json` : `${C}/copy`;
        } else {
          prep.push(
            `mkdir -p ${q}/src`,
            `echo '{"name":"q","version":"1.0.0"}' > ${q}/package.json`,
            `echo q > ${q}/src/q.js`,
          );
          if (where === 'over existing') {
            prep.push(install(q));
            if (what === 'package')
              prep.push(
                `mkdir -p ${q}/node_modules/${pkg}`,
                `echo old > ${q}/node_modules/${pkg}/old.txt`,
              );
            merge = what !== 'record';
          } else if (what === 'package' || file) prep.push(`mkdir -p ${q}/node_modules`);
          dst = {
            project: `${q}/p`,
            node_modules: `${q}/node_modules`,
            package: `${q}/node_modules/${pkg}`,
            record: `${q}/node_modules/${RECORD_NAME}`,
          }[what];
          if (where === 'over existing' && what === 'project') dst = q;
        }
        const shell = way === 'cp -r' || way === 'cp -a';
        const from = merge && shell ? `${src}/.` : src;
        const copy = shell
          ? `${way} ${from} ${dst}; echo "RESULT exit $?"`
          : `node project-copy.cjs copy '${way}' ${src} ${dst}`;
        const line = [
          ...prep,
          `cd ${P}`,
          `node project-copy.cjs snap ${C} ${P}`,
          `${copy} > ${C}/.result 2>&1`,
          `node project-copy.cjs look ${src} ${dst} ${C} ${P}`,
        ].join('; ');
        out.push({ name: `${what} → ${where} · ${way}`, line });
      }
    }
  }
  return out;
}

export const cellLine = (out: string): string =>
  out
    .split('\n')
    .filter((t) => t.startsWith('CELL '))
    .map((t) => t.slice(5))
    .join(' | ') || `(no CELL) ${out.replaceAll('\n', ' ').slice(0, 300)}`;

export interface CopyCell {
  readonly result: string;
  readonly copiedAll: boolean;
  readonly record: string;
  readonly p: string;
  readonly q: string;
  readonly arrived: string;
}
/** A `CELL` line's fields. */
export function cellOf(line: string): CopyCell {
  const f = line.split('; ').map((x) => x.trim());
  const [got, all] = (f[1] ?? '').split(' ')[0]?.split('/') ?? [];
  return {
    result: f[0] ?? '',
    copiedAll: got === all,
    record: (f[2] ?? '').replace(/^record /, ''),
    p: (f[3] ?? '').replace(/^P record /, ''),
    q: (f[4] ?? '').replace(/^q record /, ''),
    arrived: (f[5] ?? '').replace(/^record-named files arrived /, ''),
  };
}
const ok = (result: string) => result === 'ok' || result === 'exit 0';
const code = (result: string) =>
  result.startsWith('exit ') ? result.split(' ').slice(0, 2).join(' ') : result.split(' ')[0];

export const REFERENCE = new URL('./project-copy.reference.txt', import.meta.url);
export function reference(): { versions: string; rows: Map<string, string> } {
  const [versions = '', ...lines] = readFileSync(REFERENCE, 'utf8').trim().split('\n');
  return {
    versions,
    rows: new Map(lines.map((l) => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)])),
  };
}

/** Whether the copy puts the record (when its source has one) at a record's place. */
function recordLandsAtRecordPlace(what: string, where: string): boolean {
  if (what === 'package') return false;
  if (what === 'project') return true;
  return where !== 'other name';
}

export type Judgment =
  | 'as Node'
  | 'record left out'
  | 'walk by file stops at the record'
  | 'cp -a not implemented'
  | 'a call at the record place: EPERM';

/**
 * rifty's cell against Node's. As Node, except by decision: a tree copy leaves out a record whose copy
 * would land at a record's place (ADR-0261) — all else copied, the target's own record kept; a program's
 * own walk by file stops there with EPERM; a direct copy onto a record's place is EPERM; `cp -a` is
 * refused. Nothing record-named lands anywhere, the project's record stays.
 */
export function judgeCell(
  name: string,
  rifty: CopyCell,
  node: CopyCell,
): { judged: Judgment; problems: string[] } {
  const [what = '', rest = ''] = name.split(' → ');
  const [where = '', way = ''] = rest.split(' · ');
  const problems: string[] = [];
  if (rifty.p !== 'same') problems.push(`the project's record: ${rifty.p}`);
  if (rifty.arrived !== 'none') problems.push(`record-named bytes landed: ${rifty.arrived}`);
  const kept = where === 'over existing' ? 'other bytes' : 'absent';
  const expect = (
    judged: Judgment,
    want: Partial<CopyCell> & { okResult?: boolean; codes?: readonly string[] },
  ) => {
    if (want.okResult !== undefined && ok(rifty.result) !== want.okResult)
      problems.push(`result ${rifty.result}, Node ${node.result}`);
    if (want.codes && !want.codes.includes(code(rifty.result) ?? ''))
      problems.push(`result ${rifty.result}, declared ${want.codes.join('|')}`);
    if (want.copiedAll !== undefined && rifty.copiedAll !== want.copiedAll)
      problems.push(`copied all: ${rifty.copiedAll}, expected ${want.copiedAll}`);
    if (want.record !== undefined && rifty.record !== want.record)
      problems.push(
        `record in the copy ${rifty.record}, expected ${want.record} (Node ${node.record})`,
      );
    if (want.q !== undefined && rifty.q !== want.q)
      problems.push(`the target's record ${rifty.q}, expected ${want.q}`);
    return { judged, problems };
  };
  if (way === 'cp -a') return expect('cp -a not implemented', { codes: ['exit 1'] });
  if (!recordLandsAtRecordPlace(what, where))
    return expect('as Node', {
      okResult: ok(node.result),
      copiedAll: node.copiedAll,
      record: node.record,
      q: node.q,
    });
  if (what === 'record')
    return expect('a call at the record place: EPERM', {
      codes: ['EPERM', 'exit 1'],
      record: kept,
      q: where === 'over existing' ? 'same' : 'n/a',
    });
  const q = where === 'over existing' ? 'same' : 'n/a';
  if (way === 'copyFileSync' || way === 'streams')
    return expect('walk by file stops at the record', {
      codes: ['EPERM'],
      copiedAll: false,
      record: kept,
      q,
    });
  if (way === 'fs.cpSync filter-out-record')
    return expect('as Node', {
      okResult: ok(node.result),
      copiedAll: node.copiedAll,
      record: kept,
      q: where === 'over existing' ? node.q : 'n/a',
    });
  return expect('record left out', { okResult: true, copiedAll: true, record: kept, q });
}
