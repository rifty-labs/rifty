/**
 * What a background job prints reaches its terminal whenever it prints, as in bash (ADR-0121): during the
 * next line, after it, after an empty Enter, under `wait`, after Ctrl+C. Each line `run(line, { stdinIsTTY:
 * true })` as the Playground's tab runs a typed one; the terminal `attach`ed from the start. Bash: interactive
 * bash 5.3.9 on a pty (`real-tools/background-output.ts`). A job prints when it is told to, by a file.
 */
import { type Page, expect, test } from '@playwright/test';
import {
  CELLS,
  type Cell,
  RUBBED,
  RUBBED_CELL,
  rows,
  rubbed,
  shown,
  until,
} from '../fixtures/real-tools/background-output.ts';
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
  /** The stream each of the jobs' tokens came on. */
  readonly streams: string[];
  /** What a second terminal showed: the next line's, typed there. */
  readonly other: string;
}

/** A cell on a terminal of its own; `where`: the next line on a second terminal, or the first one closed before it. */
function onRifty(
  page: Page,
  cell: Cell,
  where: 'same' | 'second' | 'closed' = 'same',
): Promise<Seen> {
  // Typed on a third terminal: it ends once the job has printed (a closed terminal's job never does).
  const go = `touch go; ${where === 'closed' ? 'sleep 1' : until(cell.left)}`;
  return page.evaluate(
    async ({ url, cell, where, go }) => {
      const { currentProject } = await import(/* @vite-ignore */ url);
      const open = () => currentProject().terminals.open();
      const line = async (
        on: ReturnType<typeof open>,
        typed: string,
        step?: typeof cell.jobStep,
      ) => {
        let out = '';
        let sent = step === undefined;
        const detach = on.attach((chunk: string) => {
          out += chunk;
          if (sent || !out.includes(step?.after as string)) return;
          sent = true;
          void on.write(step?.key as string);
        });
        const run = on.run(typed, { stdinIsTTY: true });
        await run.exited;
        await run.close();
        detach();
      };
      const hand = open();
      await line(hand, 'rm -f go A B');
      const terminal = open();
      let text = '';
      const streams: string[] = [];
      terminal.attach((chunk: string, stream: string) => {
        text += chunk;
        for (const _ of chunk.matchAll(/JOB_[AB]1/g)) streams.push(stream);
      });
      let other = '';
      const second = where === 'same' ? terminal : open();
      if (second !== terminal)
        second.attach((chunk: string) => {
          other += chunk;
        });
      for (const job of cell.jobs) await line(terminal, job, cell.jobStep);
      if (where === 'closed') await terminal.close();
      const marks: [number, number] = [text.length, 0];
      await line(second, cell.next, cell.nextStep);
      marks[1] = text.length;
      if (cell.goAfter) await line(hand, go);
      await hand.close();
      if (where !== 'closed') await terminal.close();
      if (second !== terminal) await second.close();
      return { text, marks, streams, other };
    },
    { url: sealedWorkbenchFixtureUrl, cell, where, go },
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
  const real = reference('background-output', rows);
  for (const [name, cell] of Object.entries(CELLS)) {
    const bash = await real(name);
    const { text, marks, streams } = await onRifty(page, cell);
    expect.soft(shown(text, marks), name).toEqual(bash);
    expect.soft([...new Set(streams)], name).toEqual([cell.stream]);
  }
});

test('keys typed after what a job printed on the row are rubbed out as in bash', async ({
  page,
}) => {
  const real = reference('background-output', rows);
  expect(rubbed((await onRifty(page, RUBBED_CELL)).text)).toEqual(await real(RUBBED));
});

test('a job’s output stays on its own terminal, and goes nowhere once that is closed', async ({
  page,
}) => {
  const cell = CELLS['prints after the next line | stdout | one job'] as Cell;
  const second = await onRifty(page, cell, 'second');
  expect(second.text).toMatch(/^\[1\] \d+\nJOB_A1\n/);
  expect(shown(second.other, [0, Number.POSITIVE_INFINITY])).toEqual(['NEXT_1 while']);
  const closed = await onRifty(page, cell, 'closed');
  expect(closed.text).toMatch(/^\[1\] \d+\n$/);
  expect(shown(closed.other, [0, Number.POSITIVE_INFINITY])).toEqual(['NEXT_1 while']);
});

// Declared (compat shell.md `cmd &`): a reader attached for one line's time gets what a live job of the
// terminal prints meanwhile, as the terminal shows it; `$(…)` and a redirect take the line's own.
test('a line’s capture holds what a live job prints during it', async ({ page }) => {
  const own = `touch go; ${until('A')}; echo own`;
  const beside = async (line: string) => {
    await execLine(page, 'rm -f go A');
    await execLineKeys(page, `(${until('go')}; echo LATE; touch A) &`, []);
    return (await execLine(page, line)).out;
  };
  expect(await beside(own)).toBe('LATE\nown\n');
  expect(await beside(`X=$(${own}); echo "[$X]"`)).toBe('LATE\n[own]\n');
  expect(await beside(`(${own}) > own.txt`)).toBe('LATE\n');
  expect((await execLine(page, 'cat own.txt')).out).toBe('own\n');
});
