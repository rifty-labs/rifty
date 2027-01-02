/**
 * What is on the screen of a tab, and in which order, when a background job prints around the next line: the
 * Playground's terminal widget (`RiftyTerminal`) over `createPlaygroundTerminalUi` over a Workbench terminal (COI), keys
 * typed at the widget, wired as `TerminalPanel` does; the Playground itself is not opened. Beside it the same lines in
 * bash, interactive on an 80x24 pty (`bash.py`), its bytes drawn by the same widget.
 * From the repository root, RAW a directory outside the checkout (the two runs: this tree, and with `prototype.patch`):
 *   HOST=coi RAW=<dir> LABEL=main|prototype npx playwright test -c <this dir>/playwright.config.ts order
 *   python3 -I <this dir>/table.py <dir>
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  gotoHarness,
  writeOwnerFile,
} from '../../../../../tests/browser-unit/fixtures.ts';
const OUT = process.env.RAW as string;
const LABEL = process.env.LABEL as string;
const ROUNDS = 3;
const BASH_ROUNDS = 5;
type When = 'before' | 'during' | 'after';
interface Cell {
  name: string;
  jobs: string[];
  tokens: string[];
  when: When;
  next: string | null;
  key: number | null;
  until: number;
  other: string | null;
  files: Record<string, string>;
  id: number;
  first?: number;
}
const FILES = {
  'orphan.cjs':
    "const c = require('child_process').spawn('sh', ['-c', 'sleep 2; echo ' + process.argv[2]], { detached: true, stdio: 'inherit' }); c.unref();",
  'orphan2.cjs':
    "require('child_process').spawn('sh', ['-c', 'sleep 2; echo ' + process.argv[2]], { detached: true, stdio: 'inherit' }); setInterval(() => {}, 1000);",
};
const cells: Cell[] = [];
const KINDS = ['one', 'one, goes on after', 'many lines', 'two jobs'] as const;
const add = (
  kind: (typeof KINDS)[number],
  when: When,
  nextName: string,
  next: string | null,
  key: number | null = null,
  other: string | null = null,
) => {
  const id = cells.length + 10;
  const d = when === 'before' ? 0.4 : when === 'during' ? 1.5 : 2.2;
  const t = (n: string) => `${n}.${id}`;
  const tail = kind === 'one, goes on after' ? 2 : 0;
  const jobs =
    kind === 'two jobs'
      ? [
          `(sleep ${d}; echo ${t('A1')}; sleep .4; echo ${t('A2')}) &`,
          `(sleep ${d + 0.2}; echo ${t('B1')}; sleep .4; echo ${t('B2')}) &`,
        ]
      : kind === 'many lines'
        ? [`(sleep ${d}; seq 200; echo ${t('Z1')}) &`]
        : [
            `(sleep ${d}; echo ${t('A1')}; echo ${t('a2')} >&2; echo ${t('A3')}${tail ? `; sleep ${tail}` : ''}) &`,
          ];
  const tokens =
    kind === 'two jobs'
      ? ['A1', 'B1', 'A2', 'B2']
      : kind === 'many lines'
        ? ['Z1']
        : ['A1', 'a2', 'A3'];
  cells.push({
    name: `${kind} | ${when} | ${nextName}`,
    jobs,
    tokens: tokens.map(t),
    when,
    next,
    key,
    until: d + tail + (kind === 'two jobs' ? 1.8 : 1.3),
    other,
    files: FILES,
    id,
  });
};
const nexts: [string, Record<When, [string, number | null] | null>][] = [
  ['echo', { before: ['echo next', null], during: null, after: ['echo next', null] }],
  [
    'long',
    {
      before: ['sleep 1; echo slept', null],
      during: ['sleep 4; echo slept', null],
      after: ['sleep .5; echo slept', null],
    },
  ],
  ['wait', { before: ['wait', null], during: ['wait', null], after: null }],
  ['wait %1', { before: ['wait %1', null], during: ['wait %1', null], after: null }],
  ['Enter', { before: ['', null], during: null, after: ['', null] }],
  ['fg', { before: ['fg', null], during: ['fg', null], after: null }],
  ['jobs', { before: ['jobs', null], during: null, after: ['jobs', null] }],
  [
    'Ctrl+C of sleep 30',
    { before: ['sleep 30', 0.6], during: ['sleep 30', 3], after: ['sleep 30', 0.5] },
  ],
];
for (const kind of KINDS)
  for (const when of ['before', 'during', 'after'] as const) {
    if (when === 'before' && (kind === 'many lines' || kind === 'two jobs')) continue;
    for (const [name, by] of nexts) {
      const n = by[when];
      if (n) add(kind, when, name, n[0], n[1]);
    }
  }
add('one', 'after', 'no next line', null);
add('one', 'after', 'echo on a second tab', 'echo next', null, 'tab');
for (const [name, line] of [
  ['`sh -c` with its own job', (t: string) => `sh -c '(sleep 2; echo ${t}) & sleep 30'`],
  ['node, a detached child', (t: string) => `node orphan2.cjs ${t}`],
] as const) {
  const id = cells.length + 10; // the first line itself is ended by Ctrl+C
  cells.push({
    name: `${name}, ended by Ctrl+C | after | echo`,
    jobs: [line(`S1.${id}`)],
    tokens: [`S1.${id}`],
    when: 'after',
    next: 'echo next',
    key: null,
    until: 3.6,
    other: null,
    files: FILES,
    id,
    first: 0.8,
  });
}
{
  // not jobs: output that comes after its line by another road
  const id = cells.length + 10;
  cells.push({
    name: 'a detached child of `node` | after | echo',
    jobs: [`node orphan.cjs O1.${id}`],
    tokens: [`O1.${id}`],
    when: 'after',
    next: 'echo next',
    key: null,
    until: 3.6,
    other: null,
    files: FILES,
    id,
  });
}
test('the screen around the next line', async ({ page }) => {
  test.setTimeout(900_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'background-output-kept',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  for (const [n, t] of Object.entries(FILES)) await writeOwnerFile(page, `/scratch/${n}`, t);
  const plan = Array.from({ length: ROUNDS }, () => cells).flat();
  const rifty = await page.evaluate(
    async ({ root, plan }) => {
      const load = (p: string) => import(/* @vite-ignore */ `/@fs${root}/${p}`);
      const { createPlaygroundTerminalUi } = await load(
        'apps/playground/src/adapters/playground-terminal-ui.ts',
      );
      const { currentProject } = await load(
        'tests/browser-unit/fixtures/sealed-playground-workbench.ts',
      );
      const { RiftyTerminal } = await load('packages/terminal/src/index.ts');
      const ui = createPlaygroundTerminalUi(currentProject());
      const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
      const tab = () => {
        const { id } = ui.createSession('t');
        let busy = 0;
        let text = '';
        const widget = new RiftyTerminal({
          onInput: async (line: string, typeahead: unknown) => {
            busy++;
            try {
              return await ui
                .runLine(id, line, { cols: 80, rows: 24, stdinIsTTY: true, typeahead })
                .catch((e: Error) => {
                  widget.write(`${e.message}\n`, 'stderr');
                  return 1;
                });
            } finally {
              busy--;
            }
          },
          onRawInput: (data: string) => void ui.write(id, data).catch(() => {}),
          onSignal: (signal: string) => void ui.signal(id, signal),
        });
        ui.attach(id, (chunk: string, stream: string) => {
          text += chunk;
          widget.write(chunk, stream);
        });
        const line = async (typed: string, key: number | null = null) => {
          for (const k of typed) await widget.handleInput(k);
          const ended = widget.handleInput('\r');
          if (key !== null) {
            await sleep(key * 1000);
            await widget.handleInput('\x03');
          }
          await ended;
          while (busy) await sleep(5);
        };
        return { id, widget, line, seen: () => text, screen: () => widget.snapshotBufferSettled() };
      };
      const one = async (cell: (typeof plan)[number]) => {
        const t = tab();
        await t.screen();
        (t.widget as { writePrompt(): void }).writePrompt();
        const second = cell.other ? tab() : null;
        second?.widget.writePrompt();
        for (const j of cell.jobs) await t.line(j, cell.first ?? null);
        const t0 = performance.now();
        if (cell.when === 'before')
          while (
            !cell.tokens.every((k) => t.seen().includes(`${k}\n`)) &&
            performance.now() - t0 < 4000
          )
            await sleep(10);
        if (cell.next !== null) await (second ?? t).line(cell.next, cell.key);
        await sleep(Math.max(300, cell.until * 1000 - (performance.now() - t0)));
        await t.line('');
        await t.line('echo END');
        const got = { screen: await t.screen(), second: second ? await second.screen() : null };
        await ui.closeSession(t.id);
        if (second) await ui.closeSession(second.id);
        return got;
      };
      const out = [];
      for (let a = 0; a < plan.length; a += 20)
        out.push(...(await Promise.all(plan.slice(a, a + 20).map(one))));
      return out;
    },
    { root: process.cwd(), plan },
  );
  const bashFile = `${OUT}/bash-raw.json`;
  const bashCells = cells.filter((c) => c.other === null);
  if (!existsSync(bashFile))
    writeFileSync(
      bashFile,
      execFileSync(
        'python3',
        ['-I', resolve('docs/backlog/terminal/reference/background-output-kept/bash.py')],
        {
          input: JSON.stringify({ cells: bashCells, rounds: BASH_ROUNDS }),
          encoding: 'utf8',
          maxBuffer: 1e9,
        },
      ),
    );
  const raw = JSON.parse(readFileSync(bashFile, 'utf8')) as string[];
  const bash = await page.evaluate(
    async ({ root, raw }) => {
      const { RiftyTerminal } = await import(
        /* @vite-ignore */ `/@fs${root}/packages/terminal/src/index.ts`
      );
      const out: string[] = [];
      for (const text of raw) {
        const w = new RiftyTerminal({ onInput: () => {} });
        w.term.reset();
        w.term.write(text);
        out.push(await w.snapshotBufferSettled());
        w.dispose();
      }
      return out;
    },
    { root: process.cwd(), raw },
  );
  await closeOwner(page);
  writeFileSync(
    `${OUT}/${LABEL}-raw.json`,
    JSON.stringify({
      cells,
      rifty,
      bashCells: bashCells.map((c) => c.id),
      bash,
      ROUNDS,
      BASH_ROUNDS,
    }),
  );
  console.log(`${LABEL}: ${cells.length} cells, ${ROUNDS} rounds; bash ${BASH_ROUNDS}`);
});
