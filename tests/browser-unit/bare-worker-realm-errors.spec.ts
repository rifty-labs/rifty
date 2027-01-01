import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// The Worker of a `createSandbox` without a toolchain (`runtime.eval`, B45): an error or an exit no
// frame caught, of the program or of a same-realm child, in a chain of three evaluations. Its root is
// a REPL's (`resetNodeProcessExit(…, true)`): it answers at the end of the code, so an end while the
// evaluation waits is its answer, as a synchronous `exit()`'s; one after it is told on stderr. What
// Node does with the same code (`node -e`): parity `process/bare-worker-error-forms`.
const SAY = "console.log('pre');";
const CHILD = (
  body: string,
) => `const fs = require('fs'); fs.writeFileSync('/c.js', ${JSON.stringify(body)});
await new Promise((done) => { const c = require('child_process').spawn('node', ['/c.js']);
  c.on('close', (code) => { console.log('child ' + code); done(); }); });`;
const ROOT_HEARS =
  "process.on('unhandledRejection', (e) => console.log('root got ' + (e && e.message)));";
const UNOWNED_ERROR = 'rifty: an uncaught error no process is known to own';
const UNOWNED_REJECTION = 'rifty: an unhandled rejection no process is known to own';
const NULL_REJECTION = 'UnhandledPromiseRejection: This error originated either by throwing inside';

interface Row {
  readonly name: string;
  readonly code: string;
  /** The first evaluation's answer: `true`, or `false:` and its error's message. */
  readonly answer: string;
  /** Lines its stdout and stderr must print, in this order for each. */
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  /** The third evaluation's `process.listenerCount('unhandledRejection')` and `process.exitCode`. */
  readonly third?: string;
}
const rows: readonly Row[] = [
  // While the evaluation waits: its answer, as a synchronous exit's (Node: the same status).
  {
    name: 'sync exit',
    code: `${SAY} process.exit(3);`,
    answer: 'false:process.exit(3)',
    stdout: ['pre'],
    stderr: ['Error: process.exit(3)'],
  },
  {
    name: 'microtask exit',
    code: `${SAY} queueMicrotask(() => process.exit(3));`,
    answer: 'false:process.exit(3)',
    stdout: ['pre'],
    stderr: ['Error: process.exit(3)'],
  },
  {
    name: 'promise job exit',
    code: `${SAY} Promise.resolve().then(() => process.exit(3));`,
    answer: 'false:process.exit(3)',
    stdout: ['pre'],
    stderr: ['Error: process.exit(3)'],
  },
  {
    name: 'microtask throw',
    code: `${SAY} queueMicrotask(() => { throw new Error('boom'); });`,
    answer: 'false:boom',
    stdout: ['pre'],
    stderr: ['Error: boom'],
  },
  {
    name: 'microtask throw null',
    code: `${SAY} queueMicrotask(() => { throw null; });`,
    answer: 'false:process.exit(1)',
    stdout: ['pre'],
    stderr: ['null'],
  },
  {
    name: 'microtask throw getter',
    code: `${SAY} queueMicrotask(() => { throw { get message() { throw new Error('getter'); } }; });`,
    answer: 'false:process.exit(1)',
    stdout: ['pre'],
    stderr: ['{ message: [Getter] }'],
  },
  {
    name: 'rejection',
    code: `${SAY} Promise.reject(new Error('boom'));`,
    answer: 'false:boom',
    stdout: ['pre'],
    stderr: ['Error: boom'],
  },
  {
    name: 'rejection null',
    code: `${SAY} Promise.reject(null);`,
    answer: 'false:process.exit(1)',
    stdout: ['pre'],
    stderr: [NULL_REJECTION],
  },
  {
    name: 'rejection heard',
    code: `${ROOT_HEARS} ${SAY} Promise.reject(new Error('r1'));`,
    answer: 'true',
    stdout: ['pre', 'root got r1'],
    stderr: [],
    third: '1 undefined',
  },
  // After the answer: told on stderr, the Worker goes on.
  {
    name: 'timer exit',
    code: `${SAY} setTimeout(() => process.exit(3), 0);`,
    answer: 'true',
    stdout: ['pre'],
    stderr: ['Error: process.exit(3)'],
  },
  {
    name: 'timer throw',
    code: `${SAY} setTimeout(() => { throw new Error('boom'); }, 0);`,
    answer: 'true',
    stdout: ['pre'],
    stderr: ['Error: boom'],
  },
  {
    name: 'timer rejection',
    code: `${SAY} setTimeout(() => Promise.reject(new Error('boom')), 0);`,
    answer: 'true',
    stdout: ['pre'],
    stderr: ['Error: boom'],
  },
  // Declared: no status without `exit()`.
  {
    name: 'exitCode',
    code: `${SAY} process.exitCode = 4;`,
    answer: 'true',
    stdout: ['pre'],
    stderr: [],
    third: '0 4',
  },
  // A same-realm child ran in this evaluation: no process is known to own it (compat ❌). Its status
  // is left as it is, the program hears nothing and goes on.
  {
    name: 'child microtask throw',
    code: `${ROOT_HEARS} ${CHILD("queueMicrotask(() => { throw new Error('boom'); });")}`,
    answer: 'true',
    stdout: ['child 0'],
    stderr: [UNOWNED_ERROR],
    third: '1 undefined',
  },
  {
    name: 'child rejection',
    code: `${ROOT_HEARS} ${CHILD("Promise.reject(new Error('boom'));")}`,
    answer: 'true',
    stdout: ['child 0'],
    stderr: [UNOWNED_REJECTION],
    third: '1 undefined',
  },
  // The border, one place: its own rejection after its child closed, in that evaluation ...
  {
    name: 'rejection after a child, same evaluation',
    code: `${ROOT_HEARS} ${CHILD("console.log('c');")} Promise.reject(new Error('boom'));`,
    answer: 'true',
    stdout: ['child 0'],
    stderr: [UNOWNED_REJECTION],
    third: '1 undefined',
  },
];
// ... and in the next one, where the child ran no more: the program's own again.
const NEXT = {
  name: 'rejection after a child, next evaluation',
  steps: [`${CHILD("console.log('c');")}`, `${ROOT_HEARS} Promise.reject(new Error('r2'));`],
};

// Known lines only: a report's other lines are its stack.
const LINE =
  /^(pre|root got .*|child .*|second|third .*|Error: .*|null|\{ message: \[Getter\] \}|UnhandledPromiseRejection: .*|rifty: .*)$/;

type Step = { answer: string; stdout: string[]; stderr: string[]; exits: string[] };

test("the runtime Worker's unowned errors and exits, in a chain of three evaluations", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/unit-harness.html');
  const chains = [...rows.map((r) => ({ name: r.name, steps: [r.code] })), NEXT];
  const third =
    "console.log('third ' + process.listenerCount('unhandledRejection') + ' ' + process.exitCode);";
  const results = await page.evaluate(
    async ({ root, chains, line, third }) => {
      const host = await import(/* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`);
      const keep = new RegExp(line);
      const out: Record<string, Step[]> = {};
      for (const { name, steps } of chains) {
        const rt = host.spawnRuntime({
          workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
        });
        let step: Step = { answer: '', stdout: [], stderr: [], exits: [] };
        rt.on((e: { type: string; chunk?: string; reason?: string }) => {
          if (e.type === 'exit') step.exits.push(String(e.reason));
          if (e.type !== 'stdout' && e.type !== 'stderr') return;
          for (const l of (e.chunk ?? '').split('\n')) if (keep.test(l)) step[e.type].push(l);
        });
        const done: Step[] = [];
        for (const code of [...steps, "console.log('second');", third]) {
          step.answer = await Promise.race([
            Promise.resolve()
              .then(() => rt.eval(`${code}\nvoid 0`, { cwd: '/' }))
              .then(
                (r: { ok: boolean; error?: { message: string } }) =>
                  r.ok ? 'true' : `false:${r.error?.message}`,
                (e: unknown) => `rejected:${String(e).slice(0, 80)}`,
              ),
            new Promise<string>((r) => setTimeout(() => r('no answer'), 5000)),
          ]);
          // What comes after the answer (a timer's end) belongs to it: a few of the Worker's turns.
          await new Promise((r) => setTimeout(r, 100));
          done.push(step);
          step = { answer: '', stdout: [], stderr: [], exits: [] };
        }
        rt.dispose();
        out[name] = done;
      }
      return out;
    },
    { root: repoRoot, chains, line: LINE.source, third },
  );
  const inOrder = (seen: readonly string[], want: readonly string[]) => {
    let at = 0;
    for (const l of seen) if (at < want.length && l.startsWith(want[at]!)) at++;
    return at === want.length;
  };
  for (const row of rows) {
    const [first, second, last] = results[row.name]!;
    const got = {
      answer: first!.answer,
      stdout: inOrder(first!.stdout, row.stdout),
      stderr: inOrder(first!.stderr, row.stderr),
      // Nothing but the owner line goes to the program, a child's error never to its listener.
      quiet:
        row.stderr.length > 0 ||
        first!.stderr.every((l) => !l.startsWith('Error') && !l.startsWith('rifty')),
      unheard:
        !row.name.startsWith('child') || first!.stdout.every((l) => !l.startsWith('root got')),
      exits: [...first!.exits, ...second!.exits, ...last!.exits],
      next: second!.answer,
      third: `${last!.answer} ${last!.stdout.join('|')}`,
    };
    expect.soft(got, `${row.name}: ${JSON.stringify(results[row.name])}`).toEqual({
      answer: row.answer,
      stdout: true,
      stderr: true,
      quiet: true,
      unheard: true,
      exits: [],
      next: 'true',
      third: `true third ${row.third ?? '0 undefined'}`,
    });
  }
  const [withChild, ownRejection, afterIt] = results[NEXT.name]!;
  expect(
    [
      withChild!.answer,
      withChild!.stdout,
      ownRejection!.answer,
      ownRejection!.stdout,
      ownRejection!.stderr,
      afterIt!.answer,
    ],
    JSON.stringify(results[NEXT.name]),
  ).toEqual(['true', ['child 0'], 'true', ['root got r2'], [], 'true']);
  expect(pageErrors).toEqual([]);
});
