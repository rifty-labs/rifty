// Copy to tests/browser-unit/<name>.spec.ts to run. Each of PROBE_FILES (comma list, `file.cjs#argument`, in PROBE_DIR) goes as
// `node file.cjs argument` in the COI Workbench, on a page of its own, PROBE_PAGES at a time; output to PROBE_OUT.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  writeOwnerFile,
} from './fixtures.ts';
const dir = process.env.PROBE_DIR ?? '';
const out = process.env.PROBE_OUT ?? '';
const repeat = Number(process.env.PROBE_REPEAT ?? 1);
test('probe', async ({ browser }) => {
  test.setTimeout(3_600_000);
  mkdirSync(out, { recursive: true });
  const queue = (process.env.PROBE_FILES ?? '').split(',');
  await Promise.all(
    Array.from({ length: Number(process.env.PROBE_PAGES ?? 4) }, async (_, worker) => {
      for (let spec = queue.shift(); spec; spec = queue.shift()) {
        const context = await browser.newContext();
        const page = await context.newPage();
        const [file, arg] = spec.split('#');
        const name = file!.replace(/\.c?js$/, '');
        const as = arg ? `${name}@${arg.replace(/\W+/g, '_')}` : name;
        await gotoHarness(page);
        await bootOwner(page, {
          workspaceId: `bu-c33-${worker}-${queue.length}`,
          template: 'hidden-empty',
          persistence: 'ephemeral',
        });
        await writeOwnerFile(page, '/scratch/p/package.json', '{}\n');
        await writeOwnerFile(page, `/scratch/p/${file}`, readFileSync(`${dir}/${file}`, 'utf8'));
        for (let run = 1; run <= repeat; run++) {
          const done = await execLine(
            page,
            `node p/${file} ${arg ? `'${arg}'` : ''} > p/o.out 2> p/o.err`,
          );
          const so = await readOwnerFile(page, '/scratch/p/o.out');
          const se = await readOwnerFile(page, '/scratch/p/o.err');
          writeFileSync(
            `${out}/${as}.${run}.txt`,
            `${so.ok ? so.text : `NO OUTPUT ${so.error}\n`}exit ${done.exit}\n${se.ok && se.text ? `STDERR ${se.text}` : ''}`,
          );
        }
        await closeOwner(page);
        await context.close();
      }
    }),
  );
});
