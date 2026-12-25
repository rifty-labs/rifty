/**
 * Ctrl-C and Stop while a command waits for the terminal's input. Readings: bash 5.3 on a PTY,
 * coreutils 9.7, Node 24.16.0, 2026-12-25: `^C`, 130, the rest of the line does not run.
 */
import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLineKeys, execLineUntil, gotoHarness } from './fixtures.ts';

const NODE = `node -e "process.stdin.on('data',d=>console.log('d'+d)).on('end',()=>console.log('end'))"`;
/** What a line shows for `ab` and Enter typed, before the key. */
const LINES: readonly (readonly [line: string, shown: string])[] = [
  ['cat', 'ab\nab\n'],
  ['wc -l', 'ab\n'],
  ['grep x', 'ab\n'],
  ['cat | wc -l', 'ab\n'],
  ['x=$(</dev/stdin)', 'ab\n'],
  ['while read x; do :; done', 'ab\n'],
  ['timeout 9 wc -l', 'ab\n'],
  ['timeout 9 cat', 'ab\nab\n'],
  ['sh -c "cat; echo in"', 'ab\nab\n'],
  [`cat | ${NODE}`, 'ab\n'],
];
const INTERRUPTED = { code: null, signal: 'SIGINT' };
/** The line's end, or its name in the failure: one that waits on would stall the tab. */
function ends<T>(line: string, run: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`does not end: ${line}`)), 20_000);
  });
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}
const text = (out: string) => stripVTControlCharacters(out).replaceAll('\r', '');

test('Ctrl-C and Stop end a command that reads the terminal', async ({ page }) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'interrupt-reading', template: 'hidden-empty' });
  try {
    for (const [line, shown] of LINES) {
      const typed = `echo up; ${line}; echo after`;
      const pressing = execLineKeys(page, typed, [
        { after: 'up', key: 'ab\r' },
        // The terminal's echo ends in CR LF, the output of `cat` in LF.
        { after: shown === 'ab\n' ? 'ab\r\n' : 'ab\r\nab\n', key: '\x03' },
      ]);
      const pressed = await ends(`Ctrl-C: ${line}`, pressing);
      expect
        .soft([text(pressed.out), pressed.exit], `Ctrl-C: ${line}`)
        .toEqual([`up\n${shown}^C`, INTERRUPTED]);
      // Before it reads, and as it reads: a subshell keeps the job out of the report of jobs.
      for (const stop of [typed, `( (sleep 0.5; echo up) & ); ${line}; echo after`]) {
        const stopped = await ends(`Stop: ${stop}`, execLineUntil(page, stop, 'up'));
        expect
          .soft([text(stopped.out), stopped.exit], `Stop: ${stop}`)
          .toEqual(['up\n', INTERRUPTED]);
      }
    }
    // The line entered just before the key is dropped with it.
    const both = await execLineKeys(page, 'echo up; cat; echo after', [
      { after: 'up', key: 'ab\r\x03' },
    ]);
    expect.soft([text(both.out), both.exit]).toEqual(['up\n^C', INTERRUPTED]);
    // An interrupted read takes nothing from the next command, and Ctrl-D alone is no interrupt.
    const read = await execLineKeys(page, 'echo up; wc -c; echo "st $?"', [
      { after: 'up', key: 'ef\r' },
      { after: 'ef\r\n', key: '\x04' },
    ]);
    expect.soft(text(read.out)).toBe('up\nef\n3\nst 0\n');
    expect.soft(read.exit).toEqual({ code: 0, signal: null });
  } finally {
    await closeOwner(page);
  }
});
