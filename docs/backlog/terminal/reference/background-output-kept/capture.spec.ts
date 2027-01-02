/** What a reader that attaches for one line's time (`execLine`) gets while a job of an earlier line prints. Run: `order.spec.ts`, `capture` for `order`. */
import { test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
} from '../../../../../tests/browser-unit/fixtures.ts';
test('capture', async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'background-output-capture',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const say = (n: string, v: unknown) => console.log(`CAPTURE ${n}: ${JSON.stringify(v)}`);
  await execLineKeys(page, '(sleep 1; echo LATE) &', []);
  say(
    'execLine (attach for the line) `sleep 2; echo own`',
    (await execLine(page, 'sleep 2; echo own')).out,
  );
  await execLineKeys(page, '(sleep 1; echo LATE) &', []);
  say(
    'execLine `X=$(sleep 2; echo own); echo "[$X]"`',
    (await execLine(page, 'X=$(sleep 2; echo own); echo "[$X]"')).out,
  );
  await execLineKeys(page, '(sleep 1; echo LATE) &', []);
  await execLine(page, 'sleep 2; echo own > own.txt');
  say('`… > own.txt`, cat', (await execLine(page, 'cat own.txt')).out);
  await execLineKeys(page, '(sleep 1; echo LATE) > job.txt &', []);
  say(
    'job with its output in a file, execLine `sleep 2; echo own`',
    (await execLine(page, 'sleep 2; echo own')).out,
  );
  await closeOwner(page);
});
