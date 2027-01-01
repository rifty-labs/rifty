/**
 * Both hosts' side of `project-copy`: judge the copy cells against the reference and the forge probe's
 * outcomes, print the numbers. `PROJECT_COPY_OUT` (a directory) keeps each run's lines, for a
 * comparison of two trees.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ForgeRun, forgeOutcomes, forgeProblems } from './install-record-forge.ts';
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

export function judgeForge(host: Host, run: ForgeRun): Report {
  const outcomes = forgeOutcomes(run);
  const problems = forgeProblems(outcomes);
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
