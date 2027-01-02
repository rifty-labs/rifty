/**
 * What a background job prints, seen on the terminal it was started on, by when it prints against the next line typed
 * there. HOST=coi: the Workbench terminal, `terminals.open()`, each line `run(line, { stdinIsTTY: true })` as the
 * Playground's tab runs a typed one, each cell its own terminal, `attach`ed from the start to the end; then the same
 * lines in bash, interactive on a pty (`bash-pty.py`). HOST=no-coi: the job's line by the SDK's `project().run`.
 * The job prints `OUT-seen` to stdout and `ERR-seen` to stderr, then writes a file (it ran to its end). A cell: how many
 * of ROUNDS showed each, and where: before the next line, while it ran, after it (until an Enter typed at the end), or
 * with that Enter.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { type Page, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from '../../../../../tests/browser-unit/fixtures.ts';

const HOST = process.env.HOST === 'no-coi' ? 'no-coi' : 'coi';
const ROUNDS = 3;

interface Cell {
  readonly name: string;
  readonly job: string;
  readonly when: 'before' | 'during' | 'after';
  /** `null`: no next line. */
  readonly next: string | null;
  /** The next line is typed on a second terminal. */
  readonly other?: true;
  readonly file: string;
  /** Seconds watched once the next line ended. */
  readonly rest: number;
}
interface Seen {
  readonly text: string;
  /** Lengths of `text`: as the next line was typed, as it ended, as the watch ended. */
  readonly marks: readonly [number, number, number];
  readonly ran: boolean;
}

const JOBS: Record<string, (seconds: number, file: string) => string> = {
  '( … ) &': (s, f) =>
    `(sleep ${s}; printf 'OUT-%s\\n' seen; printf 'ERR-%s\\n' seen >&2; echo x > ${f}) &`,
  'node … &': (s, f) =>
    `node -e "setTimeout(() => { console.log('OUT-' + 'seen'); console.error('ERR-' + 'seen'); require('fs').writeFileSync('${f}', 'x'); }, ${s * 1000})" &`,
};
const NEXT = { '`echo next`': 'echo next', Enter: '', '`sleep 4`': 'sleep 4', '`wait`': 'wait' };
const cells: Cell[] = [];
const add = (
  job: string,
  when: Cell['when'],
  what: string,
  next: string | null,
  seconds: number,
  rest: number,
  other?: true,
) => {
  const file = `f${cells.length}`;
  const line = JOBS[job]?.(seconds, file) ?? '';
  const name = `${job} | ${what}`;
  cells.push({ name, job: line, when, next, file, rest, ...(other ? { other } : {}) });
};
for (const job of Object.keys(JOBS)) {
  add(job, 'after', 'no next line', null, 2, 5);
  for (const next of ['`echo next`', 'Enter', '`sleep 4`'] as const)
    add(job, 'before', `prints, then ${next}`, NEXT[next], 0.3, 1);
  for (const next of ['`sleep 4`', '`wait`'] as const)
    add(job, 'during', `${next}, prints while it runs`, NEXT[next], 1.5, 1);
  for (const next of ['`echo next`', 'Enter'] as const)
    add(job, 'after', `${next}, prints after it`, NEXT[next], 2, 5);
  add(job, 'after', '`echo next` on a second terminal, prints after it', 'echo next', 2, 5, true);
}

const where = ({ text, marks }: Seen, marker: string) => {
  const at = text.indexOf(marker);
  if (at === -1) return 'never';
  const [typed, ended, watched] = marks;
  return at < typed ? 'before' : at < ended ? 'while' : at < watched ? 'after' : 'with Enter';
};
const report = (list: readonly Cell[], seen: readonly Seen[]) =>
  list.map((cell, i) => {
    const rounds = Array.from({ length: ROUNDS }, (_, r) => seen[r * list.length + i] as Seen);
    const shown = (marker: string) => {
      const places = rounds.map((one) => where(one, marker));
      const n = places.filter((place) => place !== 'never').length;
      return `${n} of ${ROUNDS}${n === 0 ? '' : ` (${[...new Set(places.filter((p) => p !== 'never'))].join(', ')})`}`;
    };
    const ran = rounds.filter((one) => one.ran).length;
    return `${cell.name}: stdout ${shown('OUT-seen')} | stderr ${shown('ERR-seen')} | the job ran to its end ${ran} of ${ROUNDS}`;
  });
const raw = (list: readonly Cell[], seen: readonly Seen[]) =>
  list.map(
    (cell, i) =>
      `  ${cell.name}: ${JSON.stringify(seen[i]?.text.replace(/\[(\d)\] \d+/g, '[$1] PID'))}`,
  );

async function inWorkbench(page: Page): Promise<Seen[]> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'background-output',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  return page.evaluate(
    async ({ url, plan }) => {
      const { currentProject } = await import(/* @vite-ignore */ url);
      const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
      const one = async (cell: (typeof plan)[number], id: number) => {
        const terminals = currentProject().terminals;
        const terminal = terminals.open();
        const second = cell.other ? terminals.open() : terminal;
        let text = '';
        terminal.attach((chunk: string) => {
          text += chunk;
        });
        const line = async (on: typeof terminal, typed: string) => {
          const run = on.run(typed, { stdinIsTTY: true });
          await run.exited;
          await run.close();
        };
        const file = `${id}-${cell.file}`;
        await line(terminal, cell.job.replaceAll(cell.file, file));
        if (cell.when === 'before')
          for (let i = 0; i < 200 && !(text.includes('OUT-seen') && text.includes('ERR-seen')); i++)
            await sleep(50);
        const marks = [text.length];
        if (cell.next !== null) await line(second, cell.next);
        marks.push(text.length);
        await sleep(cell.rest * 1000);
        marks.push(text.length);
        await line(terminal, '');
        const look = terminals.open();
        let listed = '';
        look.attach((chunk: string) => {
          listed += chunk;
        });
        await line(look, `cat ${file}`);
        return { text, marks: marks as [number, number, number], ran: listed.trim() === 'x' };
      };
      const out = [];
      for (let at = 0; at < plan.length; at += 9)
        out.push(...(await Promise.all(plan.slice(at, at + 9).map((c, i) => one(c, at + i)))));
      return out;
    },
    { url: sealedWorkbenchFixtureUrl, plan: Array.from({ length: ROUNDS }, () => cells).flat() },
  );
}

async function inSdk(page: Page): Promise<string[]> {
  await page.goto('/no-coi-harness.html');
  return page.evaluate(
    async ({ root, lines }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.writeFile('/app/.keep', '');
        const out: string[] = [];
        for (const line of lines) {
          const done = await sandbox.project({ root: '/app' }).run(line).completion;
          const error = done.error === undefined ? '' : ` ${done.error.code} ${done.error.message}`;
          out.push(`exit ${done.exitCode} ${JSON.stringify(done.stdout + done.stderr)}${error}`);
        }
        return out;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), lines: cells.filter((c) => c.next === null).map((c) => c.job) },
  );
}

test('what a background job prints around the next line', async ({ page }) => {
  test.setTimeout(600_000);
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const head = `# rifty, ${HOST}, HEAD ${git('rev-parse', 'HEAD')}, origin/main ${git('rev-parse', 'origin/main')}, ${new Date().toISOString().slice(0, 10)}`;
  if (HOST === 'no-coi') {
    const answers = await inSdk(page);
    const jobs = Object.keys(JOBS);
    console.log([head, ...answers.map((answer, i) => `${jobs[i]}: ${answer}`)].join('\n'));
    return;
  }
  const seen = await inWorkbench(page);
  await closeOwner(page);
  const typed = cells.filter((cell) => !cell.other);
  const bash = JSON.parse(
    execFileSync(
      'python3',
      [
        '-I',
        resolve('docs/backlog/terminal/reference/background-output-after-next-line/bash-pty.py'),
      ],
      { input: JSON.stringify({ cells: typed, rounds: ROUNDS }), encoding: 'utf8' },
    ),
  ) as Seen[];
  const version = execFileSync('bash', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  console.log(
    [
      head,
      ...report(cells, seen),
      'the terminal, round 1:',
      ...raw(cells, seen),
      `# ${version}, interactive on a pty; node ${process.version}`,
      ...report(typed, bash),
      'the terminal, round 1:',
      ...raw(typed, bash),
    ].join('\n'),
  );
});
