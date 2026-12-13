import { patchPromiseForNextTick, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { timers } from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { afterAll, expect, it } from 'vitest';
import { runInRifty } from './run-in-rifty.ts';

const then = Promise.prototype.then;
afterAll(() => {
  Promise.prototype.then = then;
});

function barrier() {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return { gate, resume };
}

it('preserves a host timer registered by a tick behind a failing program’s tick', async () => {
  const { gate, resume } = barrier();
  let handle: ReturnType<typeof timers.setTimeout> | undefined;
  const queued = (async () => {
    await gate;
    riftyProcess.nextTick(() => {
      handle = timers.setTimeout(() => {}, 60000);
    });
  })();
  Object.assign(globalThis, { __resumeHost: resume });
  try {
    await expect(
      runInRifty({
        code: `
      globalThis.__resumeHost();
      require('node:process').nextTick(() => {});
      throw Error('retire');
    `,
      }),
    ).rejects.toThrow('retire');
    await queued;
    expect(handle).toBeDefined();
    expect(activeRefs()).toBe(1);
  } finally {
    if (handle) timers.clearTimeout(handle);
    Reflect.deleteProperty(globalThis, '__resumeHost');
  }
  expect(activeRefs()).toBe(0);
});

// One shared drain, three possible submitters. Observe the actual ref at registration,
// independent of timer deadlines or the speed of the test host.
for (const patched of [false, true]) {
  it.each(['old', 'live'])(
    `keeps each nested tick’s timer owner (%s first, patched=${patched})`,
    async (first) => {
      if (patched) patchPromiseForNextTick();
      const events: string[] = [];
      const probe = {
        ...barrier(),
        note: (s: string) => events.push(s),
        measure(label: string) {
          const before = activeRefs();
          const handle = timers.setTimeout(() => {}, 60000);
          events.push(`${label}:${activeRefs() - before}`);
          timers.clearTimeout(handle);
        },
      };
      Object.assign(globalThis, { __tickOwner: probe });
      const shared = `
      const p = require('node:process'), state = globalThis.__tickOwner;
      const queue = label => p.nextTick(function (arg) {
        'use strict';
        state.note(this === undefined ? arg : 'bad receiver');
        p.nextTick(state.measure, arg);
      }, label);
    `;
      try {
        await expect(
          runInRifty({
            code: `${shared}
        (async () => { await state.gate; queue('old') })();
        throw Error('retire');
      `,
          }),
        ).rejects.toThrow('retire');
        await runInRifty({
          code: `${shared}
        if ('${first}' === 'live') queueMicrotask(() => queue('live'));
        state.resume();
        if ('${first}' === 'old') queueMicrotask(() => queue('live'));
        Promise.resolve().then(() => state.note('then'));
      `,
        });
        const ticks =
          first === 'old' ? ['old', 'live', 'old:0', 'live:1'] : ['live', 'old', 'live:1', 'old:0'];
        expect(events).toEqual(patched ? [...ticks, 'then'] : ['then', ...ticks]);
      } finally {
        Reflect.deleteProperty(globalThis, '__tickOwner');
      }
    },
  );
}
