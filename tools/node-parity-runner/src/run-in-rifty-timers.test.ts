import { getEventListeners } from 'node:events';
import { timers } from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { runInNode } from './run-in-node.ts';
import { runInRifty } from './run-in-rifty.ts';

describe('current-realm parity timer lifetime', () => {
  it.each(['spawn', 'execFile'])(
    'keeps a failed parent’s %s deadline for a live child',
    async (method) => {
      const failure = (await runInRifty({
        kind: 'esm',
        cwd: '/project',
        setup: {
          files: {
            'project/child.cjs': "setTimeout(() => {}, 100); process.stdout.write('ready');",
          },
        },
        code: `
          import { ${method} } from 'node:child_process';
          const child = ${method}('node', ['child.cjs'], { cwd: '/project', timeout: 25 });
          child.unref();
          const closed = new Promise(resolve => child.once('close', (code, signal) => resolve([code, signal])));
          await new Promise((resolve, reject) => { child.on('error', reject); child.stdout.once('data', resolve); });
          throw { closed };
        `,
      }).catch((error: unknown) => error)) as { closed: Promise<unknown> };
      if (!failure.closed) throw failure;
      const observed = failure.closed.then((status) => ({ status, refs: activeRefs() }));
      const output = await runInRifty({ code: "setTimeout(() => console.log('next'), 150);" });
      expect(await observed).toEqual({ status: [null, 'SIGTERM'], refs: 1 });
      expect(output).toBe('next\n');
    },
  );

  it.each(['spawn', 'execFile'])(
    'retires a %s deadline even without guest listeners',
    async (method) => {
      const output = await runInRifty({
        cwd: '/project',
        setup: { files: { 'project/child.cjs': "process.stdout.write('started');" } },
        code: `
          const child = require('node:child_process').${method}('node', ['child.cjs'], { cwd: '/project', timeout: 2147483647 });
          child.removeAllListeners('exit');
          child.removeAllListeners('close');
          child.stdout.on('data', data => console.log(String(data)));
        `,
      });
      expect(output).toBe('started\n');
    },
  );

  it('a deadline holds the live program after unref and releases on timeout', async () => {
    const output = await runInRifty({
      cwd: '/project',
      setup: { files: { 'project/child.cjs': 'setTimeout(() => {}, 500);' } },
      code: `
        const child = require('node:child_process').spawn('node', ['child.cjs'], {
          cwd: '/project', stdio: 'ignore', timeout: 50
        });
        child.unref();
        child.on('close', (_, signal) => console.log(signal));
      `,
    });
    expect(output).toBe('SIGTERM\n');
  });

  it('an earlier child closing cannot release a later program’s timer', async () => {
    const prior = timers.setInterval(() => {}, 60000);
    const previous = (await runInRifty({
      kind: 'esm',
      cwd: '/project',
      setup: {
        files: {
          'project/child.cjs': "setInterval(() => {}, 60000); process.stdout.write('ready');",
        },
      },
      code: `
        import { spawn } from 'node:child_process';
        const child = spawn('node', ['child.cjs'], { cwd: '/project' });
        const closed = new Promise(resolve => child.once('close', resolve));
        await new Promise((resolve, reject) => { child.on('error', reject); child.stdout.once('data', resolve); });
        throw { child, closed };
      `,
    }).catch((error: unknown) => error)) as { child: { kill(): void }; closed: Promise<void> };
    if (!previous.child) throw previous;
    const finish = () => {
      previous.child.kill();
      timers.clearInterval(prior);
      return previous.closed.then(() => activeRefs());
    };
    Object.defineProperty(globalThis, '__closePrevious', { configurable: true, value: finish });
    try {
      const output = await runInRifty({
        code: `
          const hold = setInterval(() => {}, 60000);
          globalThis.__closePrevious().then(refs => {
            console.log('refs', refs);
            clearInterval(hold);
          });
        `,
      });
      expect(output).toBe('refs 1\n');
    } finally {
      Reflect.deleteProperty(globalThis, '__closePrevious');
      await finish();
    }
  });

  it('keeps the ref and clear semantics of a proxied timeout', async () => {
    const program = {
      code: `
        const handle = setTimeout(() => console.log('late'), 100);
        const proxy = new Proxy(handle, {});
        console.log(proxy.unref().hasRef(), proxy.ref().hasRef());
        clearTimeout(proxy);
      `,
    };
    const node = await runInNode(program);
    expect(node).toBe('false true\n');
    expect(await runInRifty(program)).toBe(node);
  });

  it('runs unref callbacks while referenced work keeps the program alive', async () => {
    const program = {
      code: `
        const hold = setInterval(() => {}, 60000);
        require('node:timers').setTimeout(() => {
          console.log('live');
          clearInterval(hold);
        }, 1).unref();
      `,
    };
    const node = await runInNode(program);
    expect(node).toBe('live\n');
    expect(await runInRifty(program)).toBe(node);
  });

  it('retires an HTTP batch’s unref interval and promise timer, preserving an earlier interval', async () => {
    const signal = new AbortController().signal;
    let ticks = 0;
    const prior = timers
      .setInterval(() => {
        ticks++;
      }, 1)
      .unref();
    const state = { signal, ended: false, late: 0 };
    Object.defineProperty(globalThis, '__timerProbe', { configurable: true, value: state });
    try {
      const first = await runInRifty({
        kind: 'http',
        code: `
          const probe = globalThis.__timerProbe;
          require('node:timers/promises').setTimeout(60000, null, { ref: false, signal: probe.signal });
          const interval = setInterval(() => {
            if (probe.ended) {
              probe.late++;
              console.log('stale');
              require('node:timers').clearInterval(interval);
            }
          }, 1).unref();
          setTimeout(() => console.log('live'), 1);
        `,
      });
      state.ended = true;
      const before = ticks;
      // The older intervals have a turn before this same-delay timer.
      const next = await runInRifty({
        kind: 'http',
        code: "setTimeout(() => console.log('next'), 1)",
      });
      expect(first).toBe('live\n');
      expect(ticks).toBeGreaterThan(before);
      expect(next).toBe('next\n');
      expect(state.late).toBe(0);
      expect(getEventListeners(signal, 'abort')).toEqual([]);
      expect(activeRefs()).toBe(0);
    } finally {
      timers.clearInterval(prior);
      Reflect.deleteProperty(globalThis, '__timerProbe');
    }
  });

  it('keeps the entry failure and cancels both referenced and unref timeouts', async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
    await expect(
      runInRifty({
        code: `
          setTimeout(() => console.log('stale timeout'), 1);
          require('node:timers').setTimeout(() => console.log('stale unref'), 1).unref();
          throw new Error('entry failed');
        `,
      }),
    ).rejects.toThrow('entry failed');
    expect(Object.getOwnPropertyDescriptor(globalThis, 'setTimeout')).toEqual(before);
    expect(activeRefs()).toBe(0);
    const next = await runInRifty({
      code: `setImmediate(() => setTimeout(() => console.log('next'), 1));`,
    });
    expect(next).toBe('next\n');
  });

  it('reports both entry and timer disposal failures and still retires the other timers', async () => {
    const failure = await runInRifty({
      code: `
        const { signal } = new AbortController();
        signal.removeEventListener = () => { throw new Error('detach failed'); };
        require('node:timers/promises').setTimeout(60000, null, { ref: false, signal });
        setTimeout(() => console.log('stale'), 1);
        throw new Error('entry failed');
      `,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      'Error: entry failed',
      'Error: detach failed',
    ]);
    expect(await runInRifty({ code: "setTimeout(() => console.log('next'), 1)" })).toBe('next\n');
  });

  it('retires timers added by throwing abort listener cleanup', async () => {
    const failure = await runInRifty({
      code: `
        const timers = require('node:timers/promises');
        function signal(schedule) {
          const { signal } = new AbortController();
          const remove = signal.removeEventListener.bind(signal);
          signal.removeEventListener = (...args) => {
            remove(...args);
            schedule();
            throw new Error('detach');
          };
          return signal;
        }
        timers.setTimeout(60000, null, { ref: false, signal: signal(() => {
          timers.setTimeout(1, null, { signal: signal(() => {
            const interval = setInterval(() => { clearInterval(interval); console.log('stale interval'); }, 1);
          }) }).then(() => console.log('stale timeout'));
        }) });
        throw new Error('entry');
      `,
    }).catch((error: unknown) => error);
    const next = await runInRifty({
      code: "setTimeout(() => setImmediate(() => console.log('next')), 1)",
    });
    expect(next).toBe('next\n');
    expect((failure as AggregateError).errors.map(String)).toEqual([
      'Error: entry',
      'Error: detach',
      'Error: detach',
    ]);
  });
});
