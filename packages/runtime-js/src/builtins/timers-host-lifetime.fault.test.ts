import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

const implementation = new URL('./timers.ts', import.meta.url).href;

it('a host without setImmediate: the scheduler port references only pending immediates', () => {
  // Observe the real external MessagePort; the scheduler and queue stay real. A host with
  // its own setImmediate (this Node) drives the queue with it, not the port.
  const source = `delete globalThis.setImmediate;const Channel=MessageChannel;let port;
globalThis.MessageChannel=class extends Channel {constructor(){super();port=this.port1;}};
const timers=await import(${JSON.stringify(implementation)});
const states=[port.hasRef()];
const cancelled=timers.setImmediate(()=>{});states.push(port.hasRef());
timers.clearImmediate(cancelled);states.push(port.hasRef());
timers.setImmediate(()=>{states.push(port.hasRef());console.log(JSON.stringify(states));});`;
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10_000 },
  );
  expect(JSON.parse(result)).toEqual([false, true, false, false]);
}, 30_000);
const programs = [
  ['idle', 'console.log("idle");'],
  ['pending', 'timers.setImmediate(()=>console.log("pending"));'],
  [
    'cancelled',
    'const handle=timers.setImmediate(()=>console.log("unexpected"));timers.clearImmediate(handle);console.log("cancelled");',
  ],
] as const;

// observable-order: importing the scheduler must not leave an idle native
// MessagePort holding its host; actual pending immediates must still run.
it.each(programs)(
  'host immediate lifetime matches Node: %s',
  (_name, program) => {
    const run = (module: string): string =>
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx',
          '--input-type=module',
          '--eval',
          `import * as timers from ${JSON.stringify(module)};${program}`,
        ],
        { encoding: 'utf8', timeout: 10_000 },
      );
    const expected = run('node:timers');
    expect(run(implementation)).toBe(expected);
  },
  30_000,
);

it('retirement cancels scheduled turns despite a changed destroyed flag and array intrinsics', () => {
  const source = `
    import { setTimeout, captureTimerBoundary, clearTimersSince, onTimerScopeDispose } from ${JSON.stringify(implementation)};
    const boundary = captureTimerBoundary();
    const h = setTimeout(() => console.log('stale'), 15);
    onTimerScopeDispose(h, () => console.log('disposed'));
    h._destroyed = true;
    const { filter, [Symbol.iterator]: iterator } = Array.prototype;
    try {
      Array.prototype.filter = Array.prototype[Symbol.iterator] = () => { throw Error('array'); };
      clearTimersSince(boundary);
    } finally {
      Array.prototype.filter = filter;
      Array.prototype[Symbol.iterator] = iterator;
    }`;
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10_000 },
  );
  expect(result).toBe('disposed\n');
}, 30_000);

it('a frozen unrefed timer cannot interrupt same-realm child retirement', () => {
  const child = 'Object.freeze(setTimeout(() => {}, 60000).unref());';
  const source = `
    import './packages/runtime-js/src/builtins/index.ts';
    import { spawn } from './packages/runtime-js/src/builtins/child_process.ts';
    import { writeFileSync } from './packages/runtime-js/src/builtins/fs.ts';
    import { installTimerGlobals } from ${JSON.stringify(implementation)};
    installTimerGlobals();
    writeFileSync('/timer.cjs', ${JSON.stringify(child)});
    spawn('node', ['/timer.cjs']).once('close', code => console.log(code));`;
  const native = `
    import { spawn } from 'node:child_process';
    spawn(process.execPath, ['-e', ${JSON.stringify(child)}]).once('close', code => console.log(code));`;
  const run = (code: string) =>
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval', code], {
      encoding: 'utf8',
      timeout: 10_000,
      cwd: new URL('../../../../', import.meta.url),
    });
  expect(run(source)).toBe(run(native));
}, 30_000);

it('a timer scheduled between terminal cleanup and command end cannot escape', () => {
  const source = `
    import { captureTimerBoundary, clearTimersSince, setTimeout } from ${JSON.stringify(implementation)};
    const boundary = captureTimerBoundary();
    clearTimersSince(boundary);
    const h = setTimeout(() => console.log('escaped'), 5);
    clearTimersSince(boundary);
    h.refresh();`;
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10_000 },
  );
  expect(output).toBe('');
}, 30_000);

it('declared: same-delay cancellation across a clock tick can lose the host race', () => {
  const run = (module: string) =>
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `
      import {setInterval, clearInterval, setTimeout} from ${JSON.stringify(module)};
      let calls = 0;
      const h = setInterval(() => {
        if (++calls !== 1) return;
        const start = Math.trunc(performance.now());
        setTimeout(() => {}, 18);
        setTimeout(() => { clearInterval(h); console.log(calls); }, 20);
        while (Math.trunc(performance.now()) < start + 2) {}
      }, 20);
    `,
      ],
      { encoding: 'utf8', timeout: 10_000 },
    );
  expect(run('node:timers')).toBe('1\n');
  // invariant: first tick always runs, at most one rearm can beat the cancellation.
  // parity: tools/node-parity-runner/cases/timers/timeout-state.test.ts (timeout-host-order)
  expect(run(implementation)).toMatch(/^[12]\n$/);
}, 30_000);

it('a refed interval survives an unrefed same-delay timeout', () => {
  const run = (module: string) =>
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `
      import {setInterval, clearInterval, setTimeout} from ${JSON.stringify(module)};
      let n = 0;
      const h = setInterval(() => {
        console.log(++n);
        if (n === 1) {
          const until = Date.now() + 75;
          while (Date.now() < until) {}
          setTimeout(() => console.log('head'), 60).unref();
        } else clearInterval(h);
      }, 60);`,
      ],
      { encoding: 'utf8', timeout: 10_000 },
    );
  expect(run('node:timers')).toBe('1\nhead\n2\n');
  // Host order differs (runtime-js/timeout-host-order), but the second tick must run.
  expect(run(implementation)).toBe('1\n2\n');
}, 30_000);

it('an interval deducts no more than the time its callback took, across a clock millisecond', () => {
  // Real clock, real host timers. Each tick starts just before a millisecond boundary and its
  // callback ends just after: two truncated readings differ by 1 there. The delay asked of the
  // host is read, never changed.
  const source = `const host = globalThis.setTimeout, clock = () => performance.now(), short = [];
let asked, ticks = 0;
globalThis.setTimeout = (fire, delay, ...args) => {
  asked = delay;
  return host((...a) => {
    while (clock() % 1 < 0.9);
    const before = clock();
    fire(...a);
    if (ticks < 20 && asked < 10 - (clock() - before)) short.push(asked);
  }, delay, ...args);
};
const { setInterval, clearInterval } = await import(${JSON.stringify(implementation)});
const interval = setInterval(() => {
  const ms = Math.trunc(clock());
  while (Math.trunc(clock()) === ms);
  if (++ticks === 20) { clearInterval(interval); console.log(JSON.stringify(short)); }
}, 10);`;
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10_000 },
  );
  expect(JSON.parse(result)).toEqual([]);
}, 30_000);
