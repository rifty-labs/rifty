import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// The Worker of a `createSandbox` without a toolchain (`runtime.eval`, B45): an error or an exit no
// frame caught, of the program or of a same-realm child, in a chain of three evaluations. Its root is
// a REPL's (`resetNodeProcessExit(…, true)`): it answers at the end of the code, so an end while the
// evaluation waits is its answer, as a synchronous `exit()`'s; one after it is told on stderr. What
// Node does with the same code (`node -e`): parity `process/bare-worker-error-forms`. Once a
// same-realm child has run in the Worker, an asynchronous error may be a continuation of the child's,
// which runs as its parent (`backlog/runtime-js/same-realm-child-after-await`): nobody's (compat ❌).
const SAY = "console.log('pre');";
const CHILD = (
  body: string,
) => `const fs = require('fs'); fs.writeFileSync('/c.js', ${JSON.stringify(body)});
await new Promise((done) => { const c = require('child_process').spawn('node', ['/c.js']);
  c.on('close', (code) => { console.log('child ' + code); done(); }); });`;
const ROOT_HEARS =
  "process.on('unhandledRejection', (e) => console.log('root got ' + (e && e.message)));";
const UNOWNED_ERROR =
  'rifty: an uncaught error no process is known to own (a same-realm child has run in this Worker)';
const UNOWNED_REJECTION =
  'rifty: an unhandled rejection no process is known to own (a same-realm child has run in this Worker)';
const HOSTILE =
  'new Proxy({}, { get() { throw 1; }, getPrototypeOf() { throw 2; }, has() { throw 3; }, ownKeys() { throw 4; }, getOwnPropertyDescriptor() { throw 5; } })';
const TRACE = '(Use `node --trace-uncaught ...` to show where the exception was thrown)';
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
  // The browser tells a rejection in a task of its own, after the answer: stderr (Node: status 1).
  {
    name: 'rejection',
    code: `${SAY} Promise.reject(new Error('boom'));`,
    answer: 'true',
    stdout: ['pre'],
    stderr: ['Error: boom'],
  },
  {
    name: 'rejection null',
    code: `${SAY} Promise.reject(null);`,
    answer: 'true',
    stdout: ['pre'],
    stderr: [NULL_REJECTION],
  },
  // Handled later in that task: none, as in Node.
  {
    name: 'rejection handled in its task',
    code: `${SAY} const p = Promise.reject(new Error('boom')); queueMicrotask(() => p.catch(() => {}));`,
    answer: 'true',
    stdout: ['pre'],
    stderr: [],
  },
  {
    name: 'rejection heard',
    code: `${ROOT_HEARS} ${SAY} Promise.reject(new Error('r1'));`,
    answer: 'true',
    stdout: ['pre', 'root got r1'],
    stderr: [],
    third: '1 undefined',
  },
  // A thrown value whose every trap throws: its report cannot be whole, the end still comes (Node:
  // status 1, a report without the value).
  {
    name: 'microtask throw hostile',
    code: `${SAY} queueMicrotask(() => { throw ${HOSTILE}; });`,
    answer: 'false:process.exit(1)',
    stdout: ['pre'],
    stderr: [TRACE],
  },
  {
    name: 'waiting for ever, timer throw hostile',
    code: `${SAY} await new Promise(() => setTimeout(() => { throw ${HOSTILE}; }, 0));`,
    answer: 'false:process.exit(1)',
    stdout: ['pre'],
    stderr: [TRACE],
  },
  {
    name: 'rejection hostile',
    code: `${SAY} Promise.reject(${HOSTILE});`,
    answer: 'true',
    stdout: ['pre'],
    stderr: [TRACE],
  },
  // Code that never answers itself: the end is its answer, not a wait for ever.
  {
    name: 'waiting for ever, timer throw',
    code: `${SAY} await new Promise(() => setTimeout(() => { throw new Error('boom'); }, 0));`,
    answer: 'false:boom',
    stdout: ['pre'],
    stderr: ['Error: boom'],
  },
  {
    name: 'waiting for ever, timer exit',
    code: `${SAY} await new Promise(() => setTimeout(() => process.exit(3), 0));`,
    answer: 'false:process.exit(3)',
    stdout: ['pre'],
    stderr: ['Error: process.exit(3)'],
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
  // A same-realm child runs in this evaluation: no process is known to own it. Its status is left as
  // it is, the program hears nothing and goes on.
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
];
// A rejection of the body, the next evaluation sent at its answer: told once, the next one whole.
const AT_ONCE = {
  name: 'rejection, the next evaluation at once',
  steps: [`${SAY} Promise.reject(new Error('boom'));`],
};

// Known lines only: a report's other lines are its stack.
const LINE =
  /^(pre|root got .*|child .*|second|third .*|Error: .*|null|\{ message: \[Getter\] \}|UnhandledPromiseRejection: .*|rifty: .*|\(Use `node --trace-uncaught .*)$/;

type Step = { answer: string; stdout: string[]; stderr: string[]; exits: string[] };
/** `until`: lines (by prefix) the chain must have printed, counted from its start, before the next step. */
type Stage = string | { readonly code: string; readonly until: readonly string[] };
type Chain = { name: string; steps: readonly Stage[] };

const SECOND = "console.log('second');";
const THIRD =
  "console.log('third ' + process.listenerCount('unhandledRejection') + ' ' + process.exitCode);";

/** Each chain in a Worker of its own: per evaluation its answer, known lines and the host's `exit`s. */
function runChains(page: Page, chains: readonly Chain[]): Promise<Record<string, Step[]>> {
  return page.evaluate(
    async ({ root, chains, line }) => {
      const host = await import(/* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`);
      const keep = new RegExp(line);
      const out: Record<string, Step[]> = {};
      for (const { name, steps } of chains) {
        const rt = host.spawnRuntime({
          workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
        });
        let step: Step = { answer: '', stdout: [], stderr: [], exits: [] };
        const seen: string[] = [];
        let waiter: { until: readonly string[]; resolve: () => void } | undefined;
        // Every line wanted, as often as wanted: what comes after an answer (a timer's end) is waited for.
        const check = () => {
          if (waiter === undefined) return;
          // A Worker that crashed prints no more: nothing to wait for.
          if (step.exits.length > 0) {
            const { resolve } = waiter;
            waiter = undefined;
            return resolve();
          }
          const left = [...waiter.until];
          for (const l of seen) {
            const at = left.findIndex((want) => l.startsWith(want));
            if (at >= 0) left.splice(at, 1);
          }
          if (left.length > 0) return;
          const { resolve } = waiter;
          waiter = undefined;
          resolve();
        };
        rt.on((e: { type: string; chunk?: string; reason?: string }) => {
          if (e.type === 'exit') {
            step.exits.push(String(e.reason));
            return check();
          }
          if (e.type !== 'stdout' && e.type !== 'stderr') return;
          for (const l of (e.chunk ?? '').split('\n')) {
            if (!keep.test(l)) continue;
            step[e.type].push(l);
            seen.push(l);
          }
          check();
        });
        const done: Step[] = [];
        for (const stage of steps) {
          const { code, until } = typeof stage === 'string' ? { code: stage, until: [] } : stage;
          step.answer = await Promise.resolve()
            .then(() => rt.eval(`${code}\nvoid 0`, { cwd: '/' }))
            .then(
              (r: { ok: boolean; error?: { message: string } }) =>
                r.ok ? 'true' : `false:${r.error?.message}`,
              (e: unknown) => `rejected:${String(e).slice(0, 80)}`,
            );
          await new Promise<void>((resolve) => {
            waiter = { until, resolve };
            check();
          });
          done.push(step);
          step = { answer: '', stdout: [], stderr: [], exits: [] };
        }
        rt.dispose();
        out[name] = done;
      }
      return out;
    },
    { root: repoRoot, chains, line: LINE.source },
  );
}

const inOrder = (seen: readonly string[], want: readonly string[]) => {
  let at = 0;
  for (const l of seen) if (at < want.length && l.startsWith(want[at]!)) at++;
  return at === want.length;
};

test("the runtime Worker's unowned errors and exits, in a chain of three evaluations", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/unit-harness.html');
  const results = await runChains(page, [
    ...rows.map((r) => {
      const first = [...r.stdout, ...r.stderr];
      return {
        name: r.name,
        steps: [
          { code: r.code, until: first },
          { code: SECOND, until: [...first, 'second'] },
          { code: THIRD, until: [...first, 'second', 'third'] },
        ],
      };
    }),
    {
      name: AT_ONCE.name,
      steps: [
        AT_ONCE.steps[0]!,
        { code: SECOND, until: ['second'] },
        { code: THIRD, until: ['Error: boom', 'second', 'third'] },
      ],
    },
  ]);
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
  const [rejected, next, then] = results[AT_ONCE.name]!;
  const reports = [...rejected!.stderr, ...next!.stderr].filter((l) => l === 'Error: boom');
  expect(
    [rejected!.answer, next!.answer, next!.stdout, reports.length, then!.answer],
    JSON.stringify(results[AT_ONCE.name]),
  ).toEqual(['true', 'true', ['second'], 1, 'true']);
  expect(pageErrors).toEqual([]);
});

// The price, one place: once a same-realm child has run in the Worker, the program's own asynchronous
// errors are nobody's too (its `uncaughtException` and `unhandledRejection` are not called for them);
// what the call stack tells — a throw or an `exit()` of the code, one while it is answered — stays its.
const RAN = CHILD("console.log('c');");
const OWN = "new Error('own')";
interface Later {
  readonly name: string;
  readonly code: string;
  /** After a child: the answer and the stderr lines. */
  readonly answer: string;
  readonly stderr: readonly string[];
  /** Never a child: the program's own, as in the first evaluation (the table above). */
  readonly own: string;
  readonly lines: readonly string[];
}
const later: readonly Later[] = [
  {
    name: 'microtask throw',
    code: `queueMicrotask(() => { throw ${OWN}; });`,
    answer: 'true',
    stderr: [UNOWNED_ERROR],
    own: 'false:own',
    lines: ['Error: own'],
  },
  {
    name: 'timer throw',
    code: `setTimeout(() => { throw ${OWN}; }, 0);`,
    answer: 'true',
    stderr: [UNOWNED_ERROR],
    own: 'true',
    lines: ['Error: own'],
  },
  {
    name: 'rejection',
    code: `Promise.reject(${OWN});`,
    answer: 'true',
    stderr: [UNOWNED_REJECTION],
    own: 'true',
    lines: ['Error: own'],
  },
  {
    name: 'rejection heard',
    code: `${ROOT_HEARS} Promise.reject(${OWN});`,
    answer: 'true',
    stderr: [UNOWNED_REJECTION],
    own: 'true',
    lines: ['root got own'],
  },
  {
    name: 'timer rejection',
    code: `setTimeout(() => Promise.reject(${OWN}), 0);`,
    answer: 'true',
    stderr: [UNOWNED_REJECTION],
    own: 'true',
    lines: ['Error: own'],
  },
  {
    name: 'sync throw',
    code: `throw ${OWN};`,
    answer: 'false:own',
    stderr: ['Error: own'],
    own: 'false:own',
    lines: ['Error: own'],
  },
  {
    name: 'sync exit',
    code: 'process.exit(3);',
    answer: 'false:process.exit(3)',
    stderr: ['Error: process.exit(3)'],
    own: 'false:process.exit(3)',
    lines: ['Error: process.exit(3)'],
  },
  {
    name: 'microtask exit',
    code: 'queueMicrotask(() => process.exit(3));',
    answer: 'false:process.exit(3)',
    stderr: ['Error: process.exit(3)'],
    own: 'false:process.exit(3)',
    lines: ['Error: process.exit(3)'],
  },
];

test('a Worker where a same-realm child has run: its later evaluations, and one that never had one', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/unit-harness.html');
  const results = await runChains(page, [
    ...later.map((l) => ({
      name: `after a child: ${l.name}`,
      steps: [
        { code: RAN, until: ['child 0'] },
        { code: l.code, until: ['child 0', ...l.stderr] },
        { code: l.code, until: ['child 0', ...l.stderr, ...l.stderr] },
        { code: THIRD, until: ['child 0', ...l.stderr, ...l.stderr, 'third'] },
      ],
    })),
    ...later.map((l) => ({
      name: `no child: ${l.name}`,
      steps: [
        { code: SAY, until: ['pre'] },
        { code: l.code, until: ['pre', ...l.lines] },
        { code: l.code, until: ['pre', ...l.lines, ...l.lines] },
        { code: THIRD, until: ['pre', ...l.lines, ...l.lines, 'third'] },
      ],
    })),
  ]);
  for (const l of later) {
    const [ran, second, third, last] = results[`after a child: ${l.name}`]!;
    const [, own2, own3, ownLast] = results[`no child: ${l.name}`]!;
    const printed = (x: Step) => [...x.stdout, ...x.stderr];
    expect
      .soft(
        {
          ran: [ran!.answer, ran!.stdout],
          answers: [second!.answer, third!.answer],
          told: [inOrder(second!.stderr, l.stderr), inOrder(third!.stderr, l.stderr)],
          unheard: [...second!.stdout, ...third!.stdout].filter((x) => x.startsWith('root got')),
          alive: [last!.answer, ...[ran, second, third, last].flatMap((x) => x!.exits)],
          own: [
            own2!.answer,
            own3!.answer,
            inOrder(printed(own2!), l.lines),
            inOrder(printed(own3!), l.lines),
            ownLast!.answer,
          ],
        },
        `${l.name}: ${JSON.stringify(results[`after a child: ${l.name}`])} ${JSON.stringify(results[`no child: ${l.name}`])}`,
      )
      .toEqual({
        ran: ['true', ['child 0']],
        answers: [l.answer, l.answer],
        told: [true, true],
        unheard: [],
        alive: ['true'],
        own: [l.own, l.own, true, true, 'true'],
      });
  }
  expect(pageErrors).toEqual([]);
});

// A child's continuation that outlives its `exit()` and rejects during the next evaluation, one
// that never touched it: not that program's (20 Workers each, with and without its listener).
const LATE = CHILD(
  "(async () => { for (let i = 0; i < 40; i++) await new Blob([new Uint8Array(200000)]).arrayBuffer(); Promise.reject(new Error('late')); })(); process.exit(0);",
);
const WAIT = "await new Promise((r) => setTimeout(r, 400)); console.log('second');";

test("a child's continuation rejecting in the next evaluation is not that program's", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto('/unit-harness.html');
  const chains: Chain[] = [];
  for (let i = 0; i < 20; i++) {
    const next = ['child 0', 'second', UNOWNED_REJECTION];
    chains.push({
      name: `heard ${i}`,
      steps: [
        { code: LATE, until: ['child 0'] },
        { code: `${ROOT_HEARS} ${WAIT}`, until: next },
      ],
    });
    chains.push({
      name: `unheard ${i}`,
      steps: [
        { code: LATE, until: ['child 0'] },
        { code: WAIT, until: next },
      ],
    });
  }
  const results = await runChains(page, chains);
  const seen: Record<string, number> = {};
  for (const [, [ran, next]] of Object.entries(results)) {
    const key = JSON.stringify([
      ran!.answer,
      next!.answer,
      next!.stdout.filter((x) => x.startsWith('root got') || x === 'second'),
      inOrder([...ran!.stderr, ...next!.stderr], [UNOWNED_REJECTION]),
    ]);
    seen[key] = (seen[key] ?? 0) + 1;
  }
  expect(seen).toEqual({ [JSON.stringify(['true', 'true', ['second'], true])]: 40 });
  expect(pageErrors).toEqual([]);
});
