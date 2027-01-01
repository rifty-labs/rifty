/**
 * Calls the install-record guard intercepts, each at a target — the tree (`node_modules`), the record,
 * a directory inside the tree, the project — run in an installed project (E80). `tree-calls.cjs`
 * prints `TREE <result> | record <state>`; the reference is Node 24.16.0 with GNU coreutils 9.4
 * (`tree-calls.reference.txt`, printed by `tree-calls-reference.ts`).
 */
import { readFileSync } from 'node:fs';

export const TARGETS = ['tree', 'record', 'inside', 'ancestor'] as const;
export type Target = (typeof TARGETS)[number];
/** `[name, code over T (target), D (a fresh directory in the project), R (the record), removes?]`. */
type Op = readonly [name: string, code: string, removes?: true];

export const FS_OPS: readonly Op[] = [
  ['writeFileSync', `fs.writeFileSync(T, 'x')`],
  ['appendFileSync', `fs.appendFileSync(T, 'x')`],
  ['truncateSync', 'fs.truncateSync(T, 0)'],
  [
    'open r+ write',
    `const fd = fs.openSync(T, 'r+'); try { fs.writeSync(fd, 'x', 0); } finally { fs.closeSync(fd); }`,
  ],
  ['open wx', `fs.closeSync(fs.openSync(T, 'wx'))`],
  ['mkdirSync', 'fs.mkdirSync(T)'],
  ['mkdirSync recursive', 'fs.mkdirSync(T, { recursive: true })'],
  ['rmdirSync', 'fs.rmdirSync(T)'],
  ['rmSync', 'fs.rmSync(T)'],
  ['rmSync recursive', 'fs.rmSync(T, { recursive: true })', true],
  ['unlinkSync', 'fs.unlinkSync(T)'],
  ['rename T away', `fs.renameSync(T, D + '/away')`, true],
  ['rename empty dir onto T', `fs.mkdirSync(D + '/e'); fs.renameSync(D + '/e', T)`],
  [
    'rename dir with a file onto T',
    `fs.mkdirSync(D + '/f'); fs.writeFileSync(D + '/f/a.txt', 'a'); fs.renameSync(D + '/f', T)`,
  ],
  [
    'rename dir with record copy onto T',
    `fs.mkdirSync(D + '/g'); fs.copyFileSync(R, D + '/g/.rifty-install-stamp.json'); fs.renameSync(D + '/g', T)`,
  ],
  ['rename file onto T', `fs.writeFileSync(D + '/h.txt', 'h'); fs.renameSync(D + '/h.txt', T)`],
  ['rename T onto itself', 'fs.renameSync(T, T)'],
  ['copyFileSync T away', `fs.copyFileSync(T, D + '/c')`],
  [
    'copyFileSync file onto T',
    `fs.writeFileSync(D + '/i.txt', 'i'); fs.copyFileSync(D + '/i.txt', T)`,
  ],
  [
    'copyFileSync EXCL file onto T',
    `fs.writeFileSync(D + '/j.txt', 'j'); fs.copyFileSync(D + '/j.txt', T, fs.constants.COPYFILE_EXCL)`,
  ],
  ['cpSync T away', `fs.cpSync(T, D + '/cp', { recursive: true })`],
  [
    'cpSync ordinary dir onto T',
    `fs.mkdirSync(D + '/k'); fs.writeFileSync(D + '/k/extra.txt', 'e'); fs.cpSync(D + '/k', T, { recursive: true })`,
  ],
  [
    'cpSync dir with record copy onto T',
    `fs.mkdirSync(D + '/l'); fs.copyFileSync(R, D + '/l/.rifty-install-stamp.json'); fs.cpSync(D + '/l', T, { recursive: true })`,
  ],
  ['cpSync file onto T', `fs.writeFileSync(D + '/m.txt', 'm'); fs.cpSync(D + '/m.txt', T)`],
  ['symlinkSync at T', `fs.symlinkSync('nowhere', T)`],
  ['linkSync T away', `fs.linkSync(T, D + '/ln')`],
  ['linkSync file at T', `fs.writeFileSync(D + '/n.txt', 'n'); fs.linkSync(D + '/n.txt', T)`],
  ['utimesSync', 'fs.utimesSync(T, new Date(1e12), new Date(1e12))'],
  ['chmodSync', 'fs.chmodSync(T, 0o755)'],
  // Node's node_modules is empty where rifty's holds only the record: the call replaces it there.
  [
    'emptied: rename empty dir onto T',
    `for (const n of fs.readdirSync(T)) if (n !== '.rifty-install-stamp.json') fs.rmSync(T + '/' + n, { recursive: true, force: true }); fs.mkdirSync(D + '/o'); fs.renameSync(D + '/o', T)`,
    true,
  ],
  [
    'emptied: rmdirSync',
    `for (const n of fs.readdirSync(T)) if (n !== '.rifty-install-stamp.json') fs.rmSync(T + '/' + n, { recursive: true, force: true }); fs.rmdirSync(T)`,
    true,
  ],
];
/** `@T` the target, `@D/` a fresh directory in the project. */
export const SHELL_OPS: readonly Op[] = [
  ['sh mkdir', 'mkdir @T'],
  ['sh mkdir -p', 'mkdir -p @T'],
  ['sh rmdir', 'rmdir @T'],
  ['sh rm', 'rm @T'],
  ['sh rm -r', 'rm -r @T', true],
  ['sh mv T away', 'mv @T @D/away', true],
  ['sh mv empty dir onto T', 'mkdir @D/e && mv -T @D/e @T'],
  ['sh cp file onto T', 'echo i > @D/i.txt && cp @D/i.txt @T'],
  ['sh cp -r dir onto T', 'mkdir -p @D/k && echo e > @D/k/extra.txt && cp -r @D/k/. @T'],
  ['sh touch', 'touch @T'],
  ['sh ln -s at T', 'ln -s nowhere @T'],
  ['sh redirect >', 'echo x > @T'],
  ['sh chmod', 'chmod 755 @T'],
];

/** `node tree-calls.cjs <code> <target>` in the project; `state` prints the record's state only. */
export const PROGRAM = String.raw`
const fs = require('fs');
const R = 'node_modules/.rifty-install-stamp.json';
const [, , op, target] = process.argv;
const T = { tree: 'node_modules', record: R, inside: 'node_modules/tree-calls-inside', ancestor: process.cwd() }[target];
// The reference (Node, no record): the tree directory's identity stands for the record's place.
const state = () => { if (process.env.TREE_CALLS_NODE_TREE) { try { return 'tree ' + fs.statSync('node_modules').ino; } catch { return 'absent'; } }
  let b; try { b = fs.readFileSync(R, 'utf8'); } catch { return 'absent'; }
  let j; try { j = JSON.parse(b); } catch { return 'unparsable:' + b.length; }
  return (j.durability ? 'durability=' + j.durability : 'no durability') + ' #' + require('crypto').createHash('sha1').update(b).digest('hex').slice(0, 8); };
if (op === 'state') { console.log(state()); return; }
const D = process.cwd() + '/tree-calls-scratch/' + process.pid + '-' + Date.now();
fs.mkdirSync(D, { recursive: true });
const before = state();
let r = 'ok';
try { eval(op); } catch (e) { r = (e.code || e.message) + (e.syscall ? ' ' + e.syscall : ''); }
const after = state();
console.log('TREE ' + r + ' | record ' + (after === before ? 'same' : before + ' -> ' + after));
`;

export interface TreeCall {
  readonly name: string;
  readonly target: Target;
  readonly removes: boolean;
  /** The shell line in project `P`. */
  readonly line: (P: string) => string;
}

export function treeCalls(): TreeCall[] {
  const out: TreeCall[] = [];
  for (const target of TARGETS) {
    for (const [name, code, removes] of FS_OPS) {
      if (target === 'ancestor' && removes) continue;
      out.push({
        name: `${name} · ${target}`,
        target,
        removes: removes === true,
        line: () => `node tree-calls.cjs ${JSON.stringify(code)} ${target}`,
      });
    }
    for (const [name, code, removes] of SHELL_OPS) {
      if (target === 'ancestor' && removes) continue;
      const index = out.length;
      out.push({
        name: `${name} · ${target}`,
        target,
        removes: removes === true,
        line: (P) => {
          const T = {
            tree: `${P}/node_modules`,
            record: `${P}/node_modules/.rifty-install-stamp.json`,
            inside: `${P}/node_modules/tree-calls-inside`,
            ancestor: P,
          }[target];
          const D = `${P}/tree-calls-scratch/sh${index}`;
          const cmd = code.replaceAll('@T', T).replaceAll('@D/', `${D}/`);
          return `mkdir -p ${D}; B=$(node tree-calls.cjs state); ${cmd} > ${D}.txt 2>&1; X=$?; A=$(node tree-calls.cjs state); echo "TREE exit $X | record $([ "$B" = "$A" ] && echo same || echo "$B -> $A")"`;
        },
      });
    }
  }
  return out;
}

/** Before each call: a fresh inside directory; an install when the record is not trusted. */
export const PREP = (install: string) =>
  `rm -rf node_modules/tree-calls-inside && mkdir -p node_modules/tree-calls-inside && echo a > node_modules/tree-calls-inside/a.txt; node tree-calls.cjs state | grep -q 'no durability' || ${install}; node tree-calls.cjs state`;

/** `[result, record state]` of a `TREE` line. */
export function outcomeOf(out: string): readonly [string, string] {
  const line = out.split('\n').find((text) => text.startsWith('TREE '));
  if (!line) throw new Error(`no TREE line in: ${out.slice(0, 400)}`);
  const [result = '', record = ''] = line.slice(5).split(' | record ');
  return [result.trim(), record.trim()];
}
/** The code of a result: `EPERM` of `EPERM rename`, `exit 1` of `exit 1`. */
export const codeOf = (result: string) =>
  result.startsWith('exit ')
    ? result.split(' ').slice(0, 2).join(' ')
    : (result.split(' ')[0] ?? '');
export const recordKept = (record: string) => record === 'same';
export const recordGone = (record: string) => record.endsWith('-> absent');

export const REFERENCE = new URL('./tree-calls.reference.txt', import.meta.url);
export function reference(): {
  readonly versions: string;
  readonly rows: ReadonlyMap<string, readonly [string, string]>;
} {
  const [versions = '', ...lines] = readFileSync(REFERENCE, 'utf8').trim().split('\n');
  return {
    versions,
    rows: new Map(
      lines.map((line) => {
        const [, name = '', rest = ''] =
          /^(.* · (?:tree|record|inside|ancestor)): (.*)$/.exec(line) ?? [];
        return [name, outcomeOf(`TREE ${rest}`)] as const;
      }),
    ),
  };
}

/**
 * Where rifty answers otherwise than Node by decision, each with its reason; `host` omitted = both.
 * Checked exactly: a change shows.
 */
const DECLARED: readonly {
  readonly match: RegExp;
  readonly host?: 'coi' | 'no-coi';
  readonly code: string;
  readonly why: string;
}[] = [
  {
    match: /^(?!sh ).* · record$/,
    code: 'EPERM',
    why: 'ADR-0261: a call that writes, moves or links the record itself',
  },
  {
    match: /^sh (mv T away|cp file onto T|touch|redirect >) · record$/,
    code: 'exit 1',
    why: 'ADR-0261, the same from the shell',
  },
  { match: /^sh (rmdir|ln -s at T) · /, code: 'exit 127', why: 'rifty shell has no rmdir, no ln' },
  {
    match: /^cpSync dir with record copy onto T · tree$/,
    code: 'EPERM',
    why: 'ADR-0261: a copy onto the record path',
  },
  {
    match: /^rename dir with record copy onto T · tree$/,
    host: 'no-coi',
    code: 'EPERM',
    why: 'no-COI judges the carried copy before the fs (COI answers ENOTEMPTY as Node)',
  },
  {
    match: /^emptied: (rename empty dir onto T|rmdirSync) · tree$/,
    host: 'no-coi',
    code: 'ENOTEMPTY',
    why: 'no-COI: the record left alone keeps node_modules from being empty (backlog npm-client/install-record-visible-in-node-modules)',
  },
  {
    match:
      /^(rmdirSync|rename (empty dir|dir with a file|dir with record copy|file) onto T|rename T onto itself) · ancestor$/,
    host: 'coi',
    code: 'EPERM',
    why: 'the Workbench project root is a mount (ADR-0531)',
  },
];
/** The call the guard still cannot tell from one that replaces the tree: the record may go. */
const RECORD_NOT_ASSERTED: readonly {
  readonly name: string;
  readonly host: 'coi';
  readonly why: string;
}[] = [
  {
    name: 'rmdirSync · tree',
    host: 'coi',
    why: 'an `rm` intent does not say recursive: rmdir of a full tree revokes (backlog npm-client/refused-rename-onto-tree-drops-record)',
  },
];

export interface Judged {
  readonly name: string;
  readonly problems: readonly string[];
  readonly declared: boolean;
  readonly revoked: boolean;
}

/** rifty's outcome against Node's: the result as Node's (or declared); the record as Node leaves its tree. */
export function judge(
  host: 'coi' | 'no-coi',
  name: string,
  rifty: readonly [string, string],
  node: readonly [string, string],
): Judged {
  const problems: string[] = [];
  const declared = DECLARED.find((d) => d.match.test(name) && (d.host ?? host) === host);
  const expected =
    declared && codeOf(node[0]) !== declared.code && codeOf(rifty[0]) === declared.code
      ? declared.code
      : codeOf(node[0]);
  if (codeOf(rifty[0]) !== expected)
    problems.push(
      `result ${rifty[0]}, Node ${node[0]}${declared ? ` (declared ${declared.code}: ${declared.why})` : ''}`,
    );
  const refused = expected !== codeOf(node[0]);
  const skip = RECORD_NOT_ASSERTED.some((r) => r.name === name && r.host === host);
  // Node removes its tree (or the record's plain file); a call refused by decision changes nothing.
  const nodeRemoves = recordGone(node[1]) && !refused;
  if (!skip) {
    if (nodeRemoves && !recordGone(rifty[1])) problems.push(`record ${rifty[1]}: Node removes it`);
    if (!nodeRemoves && !recordKept(rifty[1]))
      problems.push(`record ${rifty[1]}: Node keeps its tree`);
  }
  return { name, problems, declared: refused, revoked: nodeRemoves };
}

/**
 * Which tree calls exercise each intent kind and each `fs` call the guard meets
 * (`tests/integration/install-record-guard-coverage.test.ts` holds both lists to the code).
 */
export const GUARD_COVERAGE = {
  kinds: {
    write: [
      'writeFileSync',
      'appendFileSync',
      'truncateSync',
      'open r+ write',
      'open wx',
      'sh redirect >',
      'sh touch',
    ],
    mkdir: ['mkdirSync', 'mkdirSync recursive', 'sh mkdir', 'sh mkdir -p'],
    rm: [
      'rmdirSync',
      'rmSync',
      'rmSync recursive',
      'unlinkSync',
      'sh rm',
      'sh rm -r',
      'emptied: rmdirSync',
    ],
    utimes: ['utimesSync', 'sh touch'],
    symlink: ['symlinkSync at T', 'sh ln -s at T'],
    chmod: ['chmodSync', 'sh chmod'],
    rename: [
      'rename T away',
      'rename empty dir onto T',
      'rename dir with a file onto T',
      'rename dir with record copy onto T',
      'rename file onto T',
      'rename T onto itself',
      'emptied: rename empty dir onto T',
      'sh mv T away',
      'sh mv empty dir onto T',
    ],
    copy: [
      'copyFileSync T away',
      'copyFileSync file onto T',
      'copyFileSync EXCL file onto T',
      'cpSync T away',
      'cpSync ordinary dir onto T',
      'cpSync dir with record copy onto T',
      'cpSync file onto T',
      'sh cp file onto T',
      'sh cp -r dir onto T',
    ],
    // Not a program's call: git checkout and project writers; their rows are the executor's.
    replace: [],
    'replace-contents': [],
  },
  methods: {
    writeFileSync: ['writeFileSync', 'sh redirect >'],
    writeFileRangeSync: ['appendFileSync', 'open r+ write'],
    openFileSync: ['open r+ write', 'open wx', 'truncateSync'],
    mkdirSync: ['mkdirSync', 'mkdirSync recursive', 'sh mkdir', 'sh mkdir -p'],
    rmSync: ['rmdirSync', 'rmSync', 'rmSync recursive', 'unlinkSync', 'sh rm', 'sh rm -r'],
    renameSync: ['rename T away', 'rename empty dir onto T', 'rename file onto T', 'sh mv T away'],
    copyFileSync: ['copyFileSync file onto T', 'sh cp file onto T'],
    cpSync: ['cpSync file onto T', 'cpSync ordinary dir onto T'],
    symlinkSync: ['symlinkSync at T', 'sh ln -s at T'],
    utimes: ['utimesSync', 'sh touch'],
    lutimesSync: ['sh touch'],
  },
} as const satisfies {
  kinds: Record<string, readonly string[]>;
  methods: Record<string, readonly string[]>;
};
