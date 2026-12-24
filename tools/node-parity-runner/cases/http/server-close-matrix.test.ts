/**
 * The server close matrix (`server-close-matrix.ts`) on Node and on rifty; the cells that differ, on
 * Node once more (a connection each, and the machine's ports are few). `close()` that
 * finishes on Node finishes on rifty, not {@link LATE_MS} later; an earlier one is declared (compat
 * `http.md`, `server.close()`). What the client got is Node's or declared by a rule
 * (`server-close-matrix.declared.ts`). Not compared: a cell in which Node's parser failed, since a
 * listener that throws out of a pooled one leaves it broken for another connection.
 * `RIFTY_MATRIX_REPORT=<file>` writes every outcome as JSON.
 */
import { writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { REPO } from './realm-build.ts';
import { DECLARED, clientText } from './server-close-matrix.declared.ts';
import { type MatrixRun, runMatrix } from './server-close-matrix.run.ts';
import { type Cell, type Outcome, matrixCells } from './server-close-matrix.ts';

/** Over both Node runs, whose ends are at 0 and 6 s. */
const LATE_MS = 1_500;
/** `UNREAD_MS` in `server-socket.ts`: the program gives its parts as the client takes them; Node's kernel does. */
const UNREAD_MS = 2_000;

type Verdict = 'hangs' | 'late' | 'undeclared' | 'unstable' | 'same';

/** Rifty's outcome of a cell against Node's, one of a run. */
function compare(cell: Cell, node: readonly Outcome[], own: Outcome): [Verdict, string] {
  const finished = node.map((outcome) => outcome.closed !== null);
  if (
    node.some((outcome) => outcome.disturbed || outcome.client.startsWith('400')) ||
    finished.includes(!finished[0])
  )
    return ['unstable', cell.id];
  const texts = node.map((outcome) => clientText(outcome.client));
  if (finished[0]) {
    if (own.closed === null) return ['hangs', `${cell.id}: Node ${texts.join(' | ')}`];
    const slowest = Math.max(...node.map((outcome) => outcome.closed ?? 0));
    const unread = cell.answer === 'big-parts' && cell.client !== 'reads' ? UNREAD_MS : 0;
    if (own.closed > slowest + LATE_MS + unread)
      return ['late', `${cell.id}: ${slowest} → ${own.closed} ms`];
  }
  if (own.refused) return ['undeclared', `${cell.id}: refused: ${own.refused}`];
  const text = clientText(own.client);
  // A killed client tells nothing more.
  const same = cell.leaver === 'killed-client' || texts.includes(text);
  if (same || texts.some((t) => DECLARED.some((rule) => rule.applies(cell, t, text))))
    return ['same', cell.id];
  return ['undeclared', `${cell.id}: ${texts[0]} → ${text}`];
}

it('server.close() finishes wherever Node 24 finishes it', async () => {
  const cells = matrixCells();
  // In turn: each is eight processes, and the tests beside this one need the machine too.
  const first = await runMatrix(cells);
  const rifty = await runMatrix(cells, REPO);
  const outcomes = (cell: Cell, ...runs: readonly MatrixRun[]): Outcome[] =>
    runs.map((run) => {
      const outcome = run.outcomes.get(cell.id);
      if (!outcome) throw new Error(`no outcome of ${cell.id}`);
      return outcome;
    });
  const verdict = (cell: Cell, ...node: readonly MatrixRun[]): [Verdict, string] =>
    compare(cell, outcomes(cell, ...node), outcomes(cell, rifty)[0] as Outcome);
  // Node may answer a cell in two ways: rifty's is compared with both.
  const again = cells.filter((cell) => !['same', 'unstable'].includes(verdict(cell, first)[0]));
  const second = await runMatrix(again);
  if (process.env.RIFTY_MATRIX_REPORT)
    writeFileSync(
      process.env.RIFTY_MATRIX_REPORT,
      JSON.stringify([first, second, rifty].map((run) => Object.fromEntries(run.outcomes))),
    );
  const found: Record<Verdict, string[]> = {
    hangs: [],
    late: [],
    undeclared: [],
    unstable: [],
    same: [],
  };
  for (const cell of cells) {
    const [kind, text] = verdict(cell, first, ...(again.includes(cell) ? [second] : []));
    found[kind].push(text);
  }
  console.warn(
    `server close matrix: ${cells.length} cells; on Node once more: ${again.length}; Node-unstable, not compared: ${found.unstable.length}`,
  );
  expect(found.hangs).toEqual([]);
  expect(found.late).toEqual([]);
  expect(found.undeclared).toEqual([]);
  // Every server closed: nothing holds its process.
  expect([first.held, second.held, rifty.held]).toEqual([false, false, false]);
  expect(rifty.uncaught).toEqual([]);
  // The comparison compares.
  expect(found.unstable.length).toBeLessThan(cells.length / 20);
}, 180_000);
