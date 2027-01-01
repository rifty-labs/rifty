/**
 * Both hosts' side of `tree-calls`: run the calls and the forge probe in an installed project, judge
 * them, print the numbers (E80). The Workbench (COI) runs the vite project; the SDK (no-COI) a project of
 * `npm-tree-removal`'s registry.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ForgeRun, forgeOutcomes, forgeProblems } from './install-record-forge.ts';
import {
  PREP,
  PROGRAM,
  REFERENCE,
  codeOf,
  judge,
  outcomeOf,
  reference,
  treeCalls,
} from './tree-calls.ts';

export type Host = 'coi' | 'no-coi';

/** The lines the page runs, in order: before each call a fresh inside directory and, if due, an install. */
export const treeCallLines = (P: string) =>
  treeCalls().flatMap((call) => [PREP('npm install > /dev/null 2>&1'), call.line(P)]);

export interface TreeCallsReport {
  readonly lines: readonly string[];
  readonly problems: readonly string[];
}

/** Judge each call's outcome against the reference; numbers first. */
export function judgeTreeCalls(host: Host, outs: readonly string[]): TreeCallsReport {
  const { versions, rows } = reference();
  const calls = treeCalls();
  let asNode = 0;
  let declared = 0;
  let kept = 0;
  let revoked = 0;
  const problems: string[] = [];
  const lines = calls.map((call, i) => {
    const rifty = outcomeOf(outs[2 * i + 1] ?? '');
    const node = rows.get(call.name);
    if (!node) throw new Error(`no reference for ${call.name}: regenerate ${REFERENCE.pathname}`);
    const judged = judge(host, call.name, rifty, node);
    if (judged.problems.length) problems.push(`${call.name}: ${judged.problems.join('; ')}`);
    if (codeOf(rifty[0]) === codeOf(node[0])) asNode++;
    if (judged.declared) declared++;
    if (judged.revoked) revoked++;
    else if (rifty[1] === 'same') kept++;
    return `${call.name}: ${rifty[0]} | record ${rifty[1]}`;
  });
  return {
    lines: [
      `# ${host}: ${calls.length} calls; result as ${versions.slice(2)}: ${asNode}; declared: ${declared}; record kept: ${kept}; removed as Node removes the tree: ${revoked}; problems: ${problems.length}`,
      ...lines,
    ],
    problems,
  };
}

/** `tree-calls.reference.txt` printed again here, when this is the reference's Node and coreutils. */
export function liveReference(): string | null {
  const node = execFileSync('node', ['--version'], { encoding: 'utf8' }).trim();
  const cp = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  if (node !== 'v24.16.0' || cp !== 'cp (GNU coreutils) 9.4') return null;
  return execFileSync(
    'node',
    ['--experimental-strip-types', new URL('./tree-calls-reference.ts', import.meta.url).pathname],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
}
export const recordedReference = () => readFileSync(REFERENCE, 'utf8');

export function judgeForge(host: Host, run: ForgeRun): TreeCallsReport {
  const outcomes = forgeOutcomes(run);
  const problems = forgeProblems(outcomes);
  const fs = [...outcomes.keys()].filter((k) => k.startsWith('fs ')).length;
  const refused = [...outcomes].filter(([k, v]) => /^fs to /.test(k) && !/^ok/.test(v)).length;
  return {
    lines: [
      `# ${host} forge: ${fs} fs calls, ${outcomes.size - fs} shell lines; writes at the record refused: ${refused}; record changed: ${[...outcomes.values()].filter((v) => /record (changed|differs)/.test(v)).length}; problems: ${problems.length}`,
      ...[...outcomes].map(([k, v]) => `${k}: ${v}`),
    ],
    problems,
  };
}

export const TREE_CALLS_PROGRAM = PROGRAM;
/** Writes `lines` where `TREE_CALLS_OUT` names (a dir), for a comparison of two trees. */
export function keep(name: string, lines: readonly string[]) {
  const dir = process.env.TREE_CALLS_OUT;
  if (dir) writeFileSync(join(dir, name), `${lines.join('\n')}\n`);
}
