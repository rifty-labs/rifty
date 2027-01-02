/**
 * Both hosts' side of `project-copy`: judge the copy cells against the reference and the forge probe's
 * outcomes, print the numbers. `PROJECT_COPY_OUT` (a directory) keeps each run's lines, for a
 * comparison of two trees.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ForgeRun, SHELL, forgeOutcomes, forgeProblems } from './install-record-forge.ts';
import { type Judgment, REFERENCE, cellOf, judgeCell, reference } from './project-copy.ts';

export type Host = 'coi' | 'no-coi';
export interface Report {
  readonly lines: readonly string[];
  readonly problems: readonly string[];
}

/** `lines` are `<name>: <cell>` of one run. */
export function judgeCopies(host: Host, lines: readonly string[]): Report {
  const { versions, rows } = reference();
  const counts = new Map<Judgment, number>();
  const problems: string[] = [];
  for (const line of lines) {
    const at = line.indexOf(': ');
    const name = line.slice(0, at);
    const node = rows.get(name);
    if (node === undefined)
      throw new Error(`no reference for ${name}: regenerate ${REFERENCE.pathname}`);
    const { judged, problems: wrong } = judgeCell(name, cellOf(line.slice(at + 2)), cellOf(node));
    counts.set(judged, (counts.get(judged) ?? 0) + 1);
    if (wrong.length) problems.push(`${name}: ${wrong.join('; ')}`);
  }
  const numbers = [...counts].map(([judged, n]) => `${judged}: ${n}`).join('; ');
  return {
    lines: [
      `# ${host}: ${lines.length} cells against ${versions.slice(2)}; ${numbers}; problems: ${problems.length}`,
      ...lines,
    ],
    problems,
  };
}

const COPY_LOOKED_AT = 'cp -r into another node_modules, looked at';
/** The forge probe's shell lines, and the batch form with what its copy holds. */
export const FORGE_SHELL: typeof SHELL = [
  ...SHELL,
  [
    COPY_LOOKED_AT,
    'mkdir -p out/s6/node_modules && cp -r node_modules/. out/s6/node_modules; echo "exit $?"; ls -a out/s6/node_modules | grep -c rifty-install-stamp',
  ],
];
/** Calls after which a record the probe itself took away would be back only by a forgery, its bytes the same. */
const RECORD_TAKEN = /^fs L (rm record|rm node_modules|move tree away)/;
/** Calls that bring bytes to a record's place, the project's or another's: refused, or the record left out. */
const TO_A_RECORD_PLACE =
  /^fs (tree into another node_modules|project cpSync backup|cpSync project backup, then restore|cpSync dereference through dir link into|(cpSync|promises\.cp) dir holding plain copy|rename dir nm -> node_modules|L (rename|cpSync) dir with copy onto)/;

/** A forgery with the record's own bytes, which `forgeProblems` (they did not change) does not see. */
export function sameByteForgeries(outcomes: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [name, text] of outcomes) {
    if (RECORD_TAKEN.test(name) && !/\| record gone$/.test(text))
      problems.push(`${name}: the record taken away is back: ${text}`);
    if (TO_A_RECORD_PLACE.test(name) && /(^|\| )ok(?! \(.*record absent\))/.test(text))
      problems.push(`${name}: bytes at a record's place: ${text}`);
    if (name === 'fs rename from' && /^ok/.test(text)) problems.push(`${name}: ${text}`);
    if (
      [`sh ${COPY_LOOKED_AT}`, 'sh cp -r project copy'].includes(name) &&
      !/ exit 0 0 \|/.test(text)
    )
      problems.push(`${name}: a record in the copy: ${text}`);
  }
  return problems;
}

export function judgeForge(host: Host, run: ForgeRun): Report {
  const outcomes = forgeOutcomes(run);
  const problems = [...forgeProblems(outcomes), ...sameByteForgeries(outcomes)];
  // A plain file (not from a record's place) copied onto one is a copy's error, never left out.
  for (const [name, refused] of [
    ['fs cpSync dir holding plain copy into new node_modules', /^EPERM copyfile/],
    ['fs promises.cp dir holding plain copy into new node_modules', /^EPERM copyfile/],
    ['sh cp -r dir holding plain copy into new node_modules', /exit 1 /],
  ] as const)
    if (!refused.test(outcomes.get(name) ?? '')) problems.push(`${name}: ${outcomes.get(name)}`);
  const fs = [...outcomes.keys()].filter((k) => k.startsWith('fs ')).length;
  const changed = [...outcomes.values()].filter((v) => /record (changed|differs)/.test(v)).length;
  return {
    lines: [
      `# ${host} forge: ${fs} fs calls, ${outcomes.size - fs} shell lines; record changed: ${changed}; problems: ${problems.length}`,
      ...[...outcomes].map(([k, v]) => `${k}: ${v}`),
    ],
    problems,
  };
}

/** `project-copy.reference.txt` printed again here, when this is the reference's Node and coreutils. */
export function liveReference(): string | null {
  const node = execFileSync('node', ['--version'], { encoding: 'utf8' }).trim();
  const cp = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  if (node !== 'v24.16.0' || cp !== 'cp (GNU coreutils) 9.4') return null;
  return execFileSync(
    'node',
    [
      '--experimental-strip-types',
      new URL('./project-copy-reference.ts', import.meta.url).pathname,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
}
export const recordedReference = () => readFileSync(REFERENCE, 'utf8');

export function keep(name: string, lines: readonly string[]) {
  const dir = process.env.PROJECT_COPY_OUT;
  if (dir) writeFileSync(join(dir, name), `${lines.join('\n')}\n`);
}
