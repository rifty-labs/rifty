import { getEventListeners } from 'node:events';
import { timers, timersPromises } from '@riftydev/runtime-js/builtins/timers';
import { activeRefs } from '@riftydev/runtime-js/internal';
import { expect, it } from 'vitest';
import { runInNode } from './run-in-node.ts';
import { runInRifty } from './run-in-rifty.ts';

it('keeps the earlier timer’s follow-ups and retires only the guest listener', async () => {
  const ctl = new AbortController();
  const { signal } = ctl;
  let ready!: () => void;
  const wait = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const old = timers.setInterval(async () => {
    if (!Reflect.get(globalThis, '__timerEntered')) return;
    timers.clearInterval(old);
    void timersPromises.setTimeout(60000, null, { signal }).catch(() => {});
    await Promise.resolve();
    void timersPromises.setTimeout(60000, null, { signal }).catch(() => {});
    ready();
  }, 1);
  Object.assign(globalThis, { __timerWait: wait, __timerSignal: signal });
  try {
    await expect(
      runInRifty({
        kind: 'esm',
        code: `
          const hold=setInterval(()=>{},60000);
          globalThis.__timerEntered=true;
          await globalThis.__timerWait;
          const tp=await import('node:timers/promises');
          tp.setTimeout(60000,null,{signal:globalThis.__timerSignal}).catch(()=>{});
          throw Error('end');
        `,
      }),
    ).rejects.toThrow('end');
    expect(getEventListeners(signal, 'abort')).toHaveLength(2);
    expect(activeRefs()).toBe(2);
  } finally {
    timers.clearInterval(old);
    ctl.abort();
    for (const name of ['__timerSignal', '__timerEntered', '__timerWait'])
      Reflect.deleteProperty(globalThis, name);
  }
  expect(activeRefs()).toBe(0);
});

it('preserves a started promise interval when the next tick is requested during a guest', async () => {
  const ctl = new AbortController();
  const signal = ctl.signal;
  const interval = timersPromises.setInterval(1, 'tick', { signal, ref: false });
  await interval.next();
  let tick: Promise<IteratorResult<string>> | undefined;
  Object.assign(globalThis, {
    __advanceTimer: () => {
      tick = interval.next();
    },
  });
  try {
    await expect(
      runInRifty({ code: "globalThis.__advanceTimer(); throw Error('end');" }),
    ).rejects.toThrow('end');
    expect(getEventListeners(signal, 'abort')).toHaveLength(1);
    expect(await tick).toEqual({ done: false, value: 'tick' });
  } finally {
    Reflect.deleteProperty(globalThis, '__advanceTimer');
    ctl.abort();
    await tick?.catch(() => {});
  }
});

it.each([
  'tp.setTimeout(10)',
  'tp.scheduler.wait(10)',
  "(async()=>{for await(const value of tp.setInterval(10,'tick')) break})()",
])('a live child keeps %s after the parent fails', async (expression) => {
  const result = (await runInRifty({
    kind: 'esm',
    cwd: '/project',
    setup: {
      files: {
        'project/child.cjs': `
          const tp=require('node:timers/promises');
          const hold=setInterval(()=>{},60000);
          const guard=setTimeout(()=>{process.stdout.write('missed');clearInterval(hold)},100);
          ${expression}.then(()=>{process.stdout.write('done');clearInterval(hold);clearTimeout(guard)});
          process.stdout.write('ready');
        `,
      },
    },
    code: `
      import {spawn} from 'node:child_process';
      const child=spawn('node',['child.cjs'],{cwd:'/project'});
      let data='';
      child.stdout.on('data',b=>data+=String(b));
      const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve([code,signal,data])));
      await new Promise((resolve,reject)=>{child.on('error',reject);child.stdout.once('data',resolve)});
      throw {closed};
    `,
  }).catch((error: unknown) => error)) as { closed: Promise<unknown> };
  if (!result.closed) throw result;
  expect(await result.closed).toEqual([0, null, 'readydone']);
});

it('a child’s terminal detaches promise listeners without running guest removal code', async () => {
  const ctl = new AbortController();
  const signal = ctl.signal;
  let unrelated = 0;
  signal.addEventListener('abort', () => {
    unrelated++;
  });
  const late: string[] = [];
  Object.assign(globalThis, {
    __childSignal: signal,
    __lateTimer: (value: string) => late.push(value),
  });
  try {
    const output = await runInRifty({
      cwd: '/project',
      setup: {
        files: {
          'project/child.cjs': `
            const tp=require('node:timers/promises');
            const signal=globalThis.__childSignal;
            const delegated={addEventListener:signal.addEventListener.bind(signal),get aborted(){return signal.aborted}};
            signal.removeEventListener=()=>{globalThis.__lateTimer('detach');throw Error('detach')};
            for(const s of [signal,delegated]){
             tp.setTimeout(60000,null,{signal:s,ref:false}).then(()=>globalThis.__lateTimer('late'),()=>globalThis.__lateTimer('abort'));
            }
            tp.setInterval(60000,null,{signal,ref:false}).next().catch(()=>globalThis.__lateTimer('interval'));
            process.exit(4);
          `,
        },
      },
      code: `
        const child=require('node:child_process').spawn('node',['child.cjs'],{cwd:'/project'});
        child.once('close',(code,signal)=>console.log(code,signal));
      `,
    });
    expect(output).toBe('4 null\n');
    expect(getEventListeners(signal, 'abort')).toHaveLength(2);
    ctl.abort();
    await Promise.resolve();
    expect(unrelated).toBe(1);
    expect(late).toEqual([]);
  } finally {
    Reflect.deleteProperty(globalThis, '__childSignal');
    Reflect.deleteProperty(globalThis, '__lateTimer');
  }
});

it('a timer armed inside a shared poll completion belongs to the submitting guest', async () => {
  const code = `
    import fs from 'node:fs/promises';
    let reads=0;
    const signal={get aborted(){
      const n=++reads;
      if(n>1)setTimeout(()=>console.log('timer',n),20);
      return false;
    }};
    console.log(await fs.readFile('/project/foo',{encoding:'utf8',signal}));
  `;
  expect(
    await runInRifty({
      kind: 'esm',
      cwd: '/project',
      setup: { files: { 'project/foo': 'ok' } },
      code,
    }),
  ).toBe('ok\ntimer 2\ntimer 3\ntimer 4\n');
});

it('promise interval abort has Node’s code, cause and listener priority', async () => {
  const program = {
    code: `
      const ac=new AbortController();
      ac.signal.addEventListener('abort', e=>e.stopImmediatePropagation());
      const it=require('node:timers/promises').setInterval(100,'tick',{signal:ac.signal});
      const print=e=>console.log(e.name,e.code,e.cause);
      it.next().then(console.log,print);
      ac.abort('stop');
      require('node:timers/promises').setInterval(1,null,{signal:ac.signal}).next().catch(print);
    `,
  };
  const node = await runInNode(program);
  expect(node).toBe('AbortError ABORT_ERR stop\nAbortError ABORT_ERR stop\n');
  expect(await runInRifty(program)).toBe(node);
});

it('an interval holds one ref and abort listener across a yield until return', async () => {
  const { signal } = new AbortController();
  const state = () => [activeRefs(), getEventListeners(signal, 'abort').length];
  const interval = timersPromises.setInterval(1, 'tick', { signal });
  expect(state()).toEqual([0, 0]);
  try {
    const tick = interval.next();
    expect(state()).toEqual([1, 1]);
    expect(await tick).toEqual({ done: false, value: 'tick' });
    expect(state()).toEqual([1, 1]);
    // The already running interval ticks before the next same-delay timeout.
    await timersPromises.setTimeout(1);
    const next = interval.next().then(() => 'tick');
    const turn = new Promise<string>((resolve) => setImmediate(() => resolve('turn')));
    expect(await Promise.race([next, turn])).toBe('tick');
  } finally {
    await interval.return(undefined);
  }
  expect(state()).toEqual([0, 0]);
});

it('starting a child does not read a getter on the parent’s live timer exports', async () => {
  const result = await runInRifty({
    cwd: '/project',
    setup: { files: { 'project/child.cjs': "process.stdout.write('ok')" } },
    code: `
      const t=require('node:timers/promises');
      const original=Object.getOwnPropertyDescriptor(t,'setImmediate');
      Object.defineProperty(t,'setImmediate',{configurable:true,get(){throw Error('parent getter')}});
      const child=require('node:child_process').spawn('node',['child.cjs'],{cwd:'/project'});
      child.stdout.on('data',b=>console.log(String(b)));
      child.on('close',code=>{
        Object.defineProperty(t,'setImmediate',original);
        console.log('close',code);
      });
    `,
  });
  expect(result).toBe('ok\nclose 0\n');
});

it.each(['cleanup', 'between', 'during'])(
  'retired timer calls stay inert when resumed %s',
  async (when) => {
    const controller = new AbortController();
    const host = timers.setInterval(() => {}, 60000);
    const events: string[] = [];
    let resume!: () => void;
    let scheduled!: () => void;
    const gate = new Promise<void>((r) => {
      resume = r;
    });
    const armed = new Promise<void>((r) => {
      scheduled = r;
    });
    const probe = {
      gate,
      resume,
      armed,
      scheduled,
      signal: controller.signal,
      note: (s: string) => events.push(s),
    };
    Object.assign(globalThis, { __lateTimerOwner: probe });
    try {
      await expect(
        runInRifty({
          code: `
      const state = globalThis.__lateTimerOwner;
      const timers = require('node:timers');
      const tp = require('node:timers/promises');
      const { signal } = new AbortController();
      signal.removeEventListener = () => {
        state.gate.then(async () => {
          await Promise.resolve();
          timers.setTimeout(() => state.note('timeout'), 1);
          const iv = timers.setInterval(() => {
            timers.clearInterval(iv);
            state.note('interval');
          }, 1);
          tp.setTimeout(1, 'promise', {signal:state.signal}).then(state.note, () => state.note('abort'));
          state.scheduled();
        });
        if ('${when}' === 'cleanup') state.resume();
        throw Error('detach');
      };
      tp.setTimeout(60000, null, {ref:false,signal});
    `,
        }),
      ).rejects.toThrow('detach');
      if (when !== 'during') {
        resume();
        await armed;
        expect(activeRefs()).toBe(1);
      }
      const output = await runInRifty({
        kind: 'esm',
        code: `
      const state = globalThis.__lateTimerOwner;
      state.resume();
      await state.armed;
      await (await import('node:timers/promises')).scheduler.wait(5);
      console.log('live');
    `,
      });
      expect(output).toBe('live\n');
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
      expect(events).toEqual([]);
      expect(activeRefs()).toBe(1);
    } finally {
      controller.abort();
      timers.clearInterval(host);
      Reflect.deleteProperty(globalThis, '__lateTimerOwner');
    }
  },
);

it('a microtask after child exit cannot reopen its promise timers', async () => {
  const ctl = new AbortController();
  const events: string[] = [];
  const probe = { signal: ctl.signal, note: (s: string) => events.push(s) };
  Object.assign(globalThis, { __lateChildTimers: probe });
  try {
    const output = await runInRifty({
      cwd: '/project',
      setup: {
        files: {
          'project/late.cjs': `
        const tp=require('node:timers/promises');
        const {signal,note}=globalThis.__lateChildTimers;
        Promise.resolve().then(()=>{
          note('resumed');
          for (const p of [tp.setTimeout(1,null,{signal}),tp.setInterval(1,null,{signal}).next(),tp.scheduler.wait(1,{signal})]) {
            p.then(()=>note('late'),()=>note('abort'));
          }
        });
        process.exit(4);
      `,
        },
      },
      code: `
        const child=require('node:child_process').spawn('node',['late.cjs'],{cwd:'/project'});
        child.on('close',code=>setTimeout(()=>console.log(code),5));
      `,
    });
    expect(output).toBe('4\n');
    expect(getEventListeners(ctl.signal, 'abort')).toHaveLength(0);
    expect(events).toEqual(['resumed']);
  } finally {
    ctl.abort();
    Reflect.deleteProperty(globalThis, '__lateChildTimers');
  }
});

it('retires buffered interval ticks with their timer', async () => {
  const iterator = (await runInRifty({
    kind: 'esm',
    code: `
      import { setInterval, setTimeout } from 'node:timers/promises';
      const interval = setInterval(1, 'tick');
      await interval.next();
      await setTimeout(1);
      throw interval;
    `,
  }).catch((error: unknown) => error)) as AsyncIterableIterator<string>;
  const next = iterator.next().then(() => 'tick');
  const turn = new Promise<string>((resolve) => setImmediate(() => resolve('turn')));
  expect(await Promise.race([next, turn])).toBe('turn');
});

it('restores the host even when a timer disposer throws an unprintable value', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
  const failure = await runInRifty({
    code: `
      const {signal} = new AbortController();
      signal.removeEventListener = () => { throw Object.create(null); };
      require('node:timers/promises').setTimeout(60000, null, {signal, ref:false});
      throw Error('entry');
    `,
  }).catch((error: unknown) => error);
  expect(Object.getOwnPropertyDescriptor(globalThis, 'setTimeout')).toEqual(before);
  expect(failure).toBeInstanceOf(AggregateError);
  const [entry, disposal] = (failure as AggregateError).errors;
  expect(entry.message).toBe('entry');
  expect(Object.getPrototypeOf(disposal)).toBeNull();
});
