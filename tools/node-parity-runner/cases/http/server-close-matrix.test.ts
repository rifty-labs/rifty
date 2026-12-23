/**
 * The server close matrix (`server-close-matrix.ts`) on Node, twice, and on rifty. `close()` that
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
import { runMatrix } from './server-close-matrix.run.ts';
import { type Cell, type Outcome, matrixCells } from './server-close-matrix.ts';

/** Over both Node runs, whose ends are at 0 and 6 s. */
const LATE_MS = 1_500;
/** `UNREAD_MS` in `server-socket.ts`: the program gives its parts as the client takes them; Node's kernel does. */
const UNREAD_MS = 2_000;

it('server.close() finishes wherever Node 24 finishes it', async () => {
  const cells = matrixCells();
  // In turn: each is eight processes, and the tests beside this one need the machine too.
  const first = await runMatrix(cells);
  const second = await runMatrix(cells);
  const rifty = await runMatrix(cells, REPO);
  if (process.env.RIFTY_MATRIX_REPORT)
    writeFileSync(
      process.env.RIFTY_MATRIX_REPORT,
      JSON.stringify([first, second, rifty].map((run) => Object.fromEntries(run.outcomes))),
    );
  const hangs: string[] = [];
  const late: string[] = [];
  const undeclared: string[] = [];
  const unstable: string[] = [];
  const count = { closed: 0, open: 0, earlier: 0 };
  const compare = (cell: Cell, node: readonly Outcome[], own: Outcome): void => {
    const finished = node.map((outcome) => outcome.closed !== null);
    if (
      node.some((outcome) => outcome.disturbed || outcome.client.startsWith('400')) ||
      finished[0] !== finished[1]
    )
      return void unstable.push(cell.id);
    const texts = node.map((outcome) => clientText(outcome.client));
    if (finished[0]) count.closed++;
    else count[own.closed === null ? 'open' : 'earlier']++;
    if (finished[0] && own.closed === null) hangs.push(`${cell.id}: Node ${texts.join(' | ')}`);
    if (finished[0] && own.closed !== null) {
      const slowest = Math.max(...node.map((outcome) => outcome.closed ?? 0));
      const unread = cell.answer === 'big-parts' && cell.client !== 'reads' ? UNREAD_MS : 0;
      if (own.closed > slowest + LATE_MS + unread)
        late.push(`${cell.id}: ${slowest} → ${own.closed} ms`);
    }
    if (own.refused) undeclared.push(`${cell.id}: refused: ${own.refused}`);
    // A killed client tells nothing more.
    if (cell.leaver === 'killed-client') return;
    const text = clientText(own.client);
    if (texts.includes(text)) return;
    if (texts.some((t) => DECLARED.some((rule) => rule.applies(cell, t, text)))) return;
    undeclared.push(`${cell.id}: ${texts[0]} → ${text}`);
  };
  for (const cell of cells) {
    const [a, b, own] = [first, second, rifty].map((run) => run.outcomes.get(cell.id));
    if (!a || !b || !own) throw new Error(`no outcome of ${cell.id}`);
    compare(cell, [a, b], own);
  }
  console.warn(
    `server close matrix: ${cells.length} cells; ${JSON.stringify(count)}; Node-unstable, not compared: ${unstable.length}`,
  );
  expect(hangs).toEqual([]);
  expect(late).toEqual([]);
  expect(undeclared).toEqual([]);
  // Every server closed: nothing holds its process.
  expect([first.held, second.held, rifty.held]).toEqual([false, false, false]);
  expect(rifty.uncaught).toEqual([]);
  // The comparison compares.
  expect(unstable.length).toBeLessThan(cells.length / 20);
}, 180_000);
