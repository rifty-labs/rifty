/**
 * What a background job prints reaches its terminal whenever it prints, as in bash (ADR-0121): during the
 * next line, after it, after an empty Enter, under `wait`, after Ctrl+C. Each line `run(line, { stdinIsTTY:
 * true })` as the Playground's tab runs a typed one; the terminal `attach`ed from the start. Bash: interactive
 * bash 5.3.9 on a pty (`real-tools/background-output.ts`).
 */
import { type Page, expect, test } from '@playwright/test';
import { CELLS, type Cell, rows, shown } from '../fixtures/real-tools/background-output.ts';
import { reference } from '../fixtures/real-tools/index.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';

interface Seen {
  readonly text: string;
  readonly marks: [number, number];
  /** What a second terminal showed: the next line's, typed there. */
  readonly other: string;
}

/** Each cell on a terminal of its own, all at once; `where`: the next line on a second terminal, or the first one closed before it. */
function onRifty(
  page: Page,
  cells: readonly Cell[],
  where: 'same' | 'second' | 'closed' = 'same',
): Promise<Seen[]> {
  return page.evaluate(
    async ({ url, cells, where }) => {
      const { currentProject } = await import(/* @vite-ignore */ url);
      const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
      const one = async (cell: (typeof cells)[number]): Promise<Seen> => {
        const terminal = currentProject().terminals.open();
        let text = '';
        terminal.attach((chunk: string) => {
          text += chunk;
        });
        let other = '';
        const second = where === 'same' ? terminal : currentProject().terminals.open();
        if (second !== terminal)
          second.attach((chunk: string) => {
            other += chunk;
          });
        const line = async (on: typeof terminal, typed: string, key?: number) => {
          const run = on.run(typed, { stdinIsTTY: true });
          if (key !== undefined) void sleep(key * 1000).then(() => on.write('\x03'));
          await run.exited;
          await run.close();
        };
        const t0 = performance.now();
        for (const job of cell.jobs) await line(terminal, job, cell.jobKey);
        if (where === 'closed') await terminal.close();
        const marks: [number, number] = [text.length, 0];
        await line(second, cell.next, cell.key);
        marks[1] = text.length;
        await sleep(Math.max(300, cell.watch * 1000 - (performance.now() - t0)));
        if (where !== 'closed') await terminal.close();
        if (second !== terminal) await second.close();
        return { text, marks, other };
      };
      return Promise.all(cells.map(one));
    },
    { url: sealedWorkbenchFixtureUrl, cells, where },
  );
}

test.beforeEach(async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'terminal-background-output',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
});
test.afterEach(async ({ page }) => closeOwner(page));

test('a background job’s output is shown against the next line as bash shows it', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const real = reference('background-output', rows);
  const names = Object.keys(CELLS);
  const bash = await Promise.all(names.map(real));
  const seen = await onRifty(
    page,
    names.map((name) => CELLS[name] as Cell),
  );
  names.forEach((name, i) => {
    const { text, marks } = seen[i] as Seen;
    expect.soft(shown(text, marks), name).toEqual(bash[i]);
  });
});

test('a job’s output stays on its own terminal, and goes nowhere once that is closed', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const cell = CELLS['prints after the next line | stdout | one job'] as Cell;
  const [second] = await onRifty(page, [cell], 'second');
  expect(second?.text).toMatch(/^\[1\] \d+\nJOB_A1\n/);
  expect(shown(second?.other ?? '', [0, Number.POSITIVE_INFINITY])).toEqual(['NEXT_1 while']);
  const [closed] = await onRifty(page, [cell], 'closed');
  expect(closed?.text).toMatch(/^\[1\] \d+\n$/);
  expect(shown(closed?.other ?? '', [0, Number.POSITIVE_INFINITY])).toEqual(['NEXT_1 while']);
});

// Declared (compat shell.md `cmd &`): a reader attached for one line's time gets what a live job of the
// terminal prints meanwhile, as the terminal shows it; `$(…)` and a redirect take the line's own.
test('a line’s capture holds what a live job prints during it', async ({ page }) => {
  const job = '(sleep 1; echo LATE) &';
  await execLineKeys(page, job, []);
  expect((await execLine(page, 'sleep 2; echo own')).out).toBe('LATE\nown\n');
  await execLineKeys(page, job, []);
  expect((await execLine(page, 'X=$(sleep 2; echo own); echo "[$X]"')).out).toBe('LATE\n[own]\n');
  await execLineKeys(page, job, []);
  await execLine(page, 'sleep 2; echo own > own.txt');
  expect((await execLine(page, 'cat own.txt')).out).toBe('own\n');
});
