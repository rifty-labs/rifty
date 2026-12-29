import { execFileSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { setTimeout as hostTurn } from 'node:timers/promises';
import { keepTimers } from '@riftydev/io/internal';
import { globalProcessManager } from '@riftydev/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { sameRealmChild } from './child_process-child.ts';
import { fork, spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { existsSync, writeFileSync } from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { beginNodeProcessNaturalExit } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';
import { installTimerGlobals } from './timers.ts';

/** The turn of a fork's last messages, its channel's end, its exit. */
const turn = async () => {
  for (let i = 0; i < 3; i++) await hostTurn(0);
};

const original = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
};
const previous = readActiveNodeProcessBootstrap();
afterEach(() => {
  Object.assign(globalThis, original);
  keepTimers(undefined);
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
  Reflect.deleteProperty(globalThis, 'inspectLeaf');
  resetSyncMirror();
});

it.each(['spawn', 'execFile'])(
  '%s releases its own deadline even without a public exit',
  async (method) => {
    installTimerGlobals();
    writeFileSync('/leaf.js', 'setInterval(()=>{},1000)');
    writeFileSync(
      '/middle.js',
      `
    const c=require('child_process')[process.argv[2]]('node',['/leaf.js'],{timeout:60000});
    c.on('exit',()=>require('fs').writeFileSync('/late','exit'));
    c.on('close',()=>require('fs').writeFileSync('/late','close'));
    if(process.argv[3]==='exit')process.exit(3);
    process.send('ready');
    setInterval(()=>{},1000);
  `,
    );
    const refs = activeRefs();
    const unrelated = setTimeout(() => {}, 60000);
    try {
      for (const mode of ['exit', 'kill']) {
        const child = fork('/middle.js', [method, mode], { silent: true, execArgv: [] });
        child.once('message', () => child.kill('SIGKILL'));
        const status = await new Promise((resolve) =>
          child.once('close', (...args) => resolve(args)),
        );
        expect(status).toEqual(mode === 'exit' ? [3, null] : [null, 'SIGKILL']);
        expect.soft(activeRefs(), mode).toBe(refs + 1);
        await turn();
        expect(existsSync('/late')).toBe(false);
      }
    } finally {
      clearTimeout(unrelated);
    }
    expect(activeRefs()).toBe(refs);
  },
);

it('a retired root releases a timed child and its abort registration without delivery', async () => {
  installTimerGlobals();
  const refs = activeRefs();
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  const controller = new AbortController();
  const other = () => {};
  controller.signal.addEventListener('abort', other);
  writeFileSync('/quick.js', 'process.exit(0)');
  const c = fork('/quick.js', [], {
    silent: true,
    execArgv: [],
    timeout: 60000,
    signal: controller.signal,
  });
  const events: string[] = [];
  for (const name of ['error', 'exit', 'disconnect', 'close']) c.on(name, () => events.push(name));
  expect(() => root.exit(6)).toThrow();
  await turn();
  expect(getEventListeners(controller.signal, 'abort')).toEqual([other]);
  controller.abort();
  expect([events, activeRefs(), c.killed]).toEqual([[], refs, false]);
});

function expectRetired(child: ReturnType<typeof fork>) {
  expect([child.exitCode, child.signalCode, child.connected, child.channel]).toEqual([
    0,
    null,
    false,
    null,
  ]);
  expect([child.stdin.destroyed, child.stdout.destroyed, child.stderr.destroyed]).toEqual([
    true,
    true,
    true,
  ]);
  for (const pipe of [child.stdout, child.stderr]) expect(pipe.listenerCount('data')).toBe(0);
}

it('root exit during spawn silences queued output and still tears down the fork', async () => {
  const refs = activeRefs();
  const root = new NodeProcess();
  root.pid = 1;
  const events: string[] = [];
  const host = globalThis.process;
  const ctl = new AbortController();
  writeFileSync(
    '/quick.js',
    "process.stdout.write('hello');process.stderr.write('err');process.exit(0)",
  );
  setActiveNodeProcessBootstrap(root);
  Reflect.set(globalThis, 'process', root);
  let child: ReturnType<typeof fork>;
  try {
    child = fork('/quick.js', [], {
      silent: true,
      execArgv: [],
      signal: ctl.signal,
      timeout: 60000,
    });
    child.once('spawn', () => {
      events.push('spawn');
      root.exit(6);
    });
    root.once('exit', (code) => events.push(`root ${code}`));
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', () => events.push('data'));
    for (const event of ['disconnect', 'exit', 'close']) child.on(event, () => events.push(event));
    await turn();
  } finally {
    Reflect.set(globalThis, 'process', host);
  }
  expect(events).toEqual(['spawn', 'root 6']);
  expectRetired(child);
  expect([activeRefs(), getEventListeners(ctl.signal, 'abort')]).toEqual([refs, []]);
});

it('an unreferenced fork still cleans up after the root begins natural exit', async () => {
  const refs = activeRefs();
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync(
    '/later.js',
    "process.once('message',()=>{process.stdout.write('late');process.exit(0)})",
  );
  const c = fork('/later.js', [], { silent: true, execArgv: [] });
  c.unref();
  c.channel?.unref();
  for (const pipe of [c.stdout, c.stderr]) (pipe as typeof pipe & { unref(): void }).unref();
  const events: string[] = [];
  root.on('exit', () => events.push('root'));
  c.on('spawn', () => {
    c.send?.('go');
    beginNodeProcessNaturalExit(root);
  });
  c.stdout.on('data', () => events.push('data'));
  for (const name of ['disconnect', 'exit', 'close']) c.on(name, () => events.push(name));
  expect(activeRefs()).toBe(refs);
  // The leaf hears 'go' on its first loop turn.
  await vi.waitFor(() => expectRetired(c));
  expect(events).toEqual(['root']);
  expect(activeRefs()).toBe(refs);
});

it.each(['kill', 'disconnect'] as const)(
  'root exit can call %s without running a guest listener',
  async (method) => {
    const root = new NodeProcess();
    root.pid = 1;
    setActiveNodeProcessBootstrap(root);
    writeFileSync('/quick.js', "process.send('ready')");
    const c = fork('/quick.js', [], { silent: true, execArgv: [] });
    const calls: unknown[] = [];
    root.once('exit', () => {
      if (method === 'kill') calls.push(c.kill());
      else calls.push(c.disconnect?.());
    });
    c.on('disconnect', () => {
      throw Error('late disconnect');
    });
    c.on('message', () => root.exit(6));
    await new Promise((resolve) => sameRealmChild(c)?.handle.once('close', resolve));
    await turn();
    expect(calls).toEqual([method === 'kill' ? true : undefined]);
  },
);

it('beforeExit can still start a fork and receive its output, exit and close', async () => {
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/hello.js', "process.stdout.write('hello');process.exit(0)");
  const events: unknown[] = [];
  const closed = new Promise<void>((resolve) => {
    root.once('beforeExit', () => {
      const c = fork('/hello.js', [], { silent: true, execArgv: [] });
      c.stdout.on('data', (chunk) => events.push(String(chunk)));
      c.on('exit', (code) => events.push(['exit', code]));
      c.on('close', (code) => {
        events.push(['close', code]);
        resolve();
      });
    });
  });
  root.emit('beforeExit', 0);
  await closed;
  expect(events).toEqual(['hello', ['exit', 0], ['close', 0]]);
});

it.each(['exit', 'kill'])(
  'a message can retire a parent before deferred fork delivery (%s)',
  async (mode) => {
    const refs = activeRefs();
    let leaf!: ReturnType<typeof fork>;
    let statusBefore: unknown;
    Reflect.set(globalThis, 'inspectLeaf', (c: typeof leaf) => {
      leaf = c;
      statusBefore = [sameRealmChild(c)?.handle.exitCode, c.exitCode, c.connected];
      if (mode === 'kill') globalProcessManager.kill(child.pid, 'SIGKILL');
    });
    writeFileSync('/send.js', "process.send('done');process.stdout.write('tail');process.exit(0)");
    writeFileSync(
      '/receive.js',
      `
    const c=require('child_process').fork('/send.js',[],{silent:true,execArgv:[]});
    const late=()=>require('fs').writeFileSync('/late','late');
    c.on('message',()=>{
      c.stdout.on('data',late);
      globalThis.inspectLeaf(c);
      if(process.argv[2]==='exit')process.exit(4);
    });
    for(const event of ['disconnect','exit','close'])c.on(event,late);
  `,
    );
    const child = spawn('node', ['/receive.js', mode]);
    const status = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
    await turn();
    expect(status).toEqual(mode === 'kill' ? [null, 'SIGKILL'] : [4, null]);
    expect(statusBefore).toEqual([0, null, true]);
    expect([existsSync('/late'), activeRefs()]).toEqual([false, refs]);
    expectRetired(leaf);
  },
);

// Live Node oracle for these cases and the proxies below: same-realm-child-stream-owner.
it.each(['end-only', 'flowing'])('pins same-realm stdin EOF (%s)', async (mode) => {
  writeFileSync(
    '/stdin.js',
    `
    if(process.argv[2]==='flowing')process.stdin.on('data',()=>{});
    process.stdin.on('end',()=>{process.stdout.write('end');process.exitCode=3});
  `,
  );
  const child = spawn('node', ['/stdin.js', mode]);
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  child.stdin.end();
  const status = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
  expect([out, status]).toEqual(mode === 'flowing' ? ['end', [3, null]] : ['', [0, null]]);
});

// Self SIGUSR2 is Node's: a signal an otherwise idle process sends itself is never delivered.
it('pins self SIGUSR2, delivers disconnect and proxied pipes', () => {
  const source = `
    const {loadBuiltin}=await import(${JSON.stringify(new URL('./index.ts', import.meta.url).href)});
    const fs=loadBuiltin('fs'),cp=loadBuiltin('child_process'),events=[];
    process.on('uncaughtException',e=>events.push('root '+e.message));
    fs.writeFileSync('/leaf.js',"process.stdout.write('hello');process.exit(0)");
    fs.writeFileSync('/middle.js',\`
      const mode=process.argv[2];
      if(mode==='self'){
        process.once('SIGUSR2',()=>{throw Error('self')});
        process.kill(process.pid,'SIGUSR2');
      }else{
        const c=require('child_process').fork('/leaf.js',[],{silent:true,execArgv:[]});
        const fail=()=>{throw Error(mode)};
        process.on('uncaughtException',e=>process.stdout.write('middle '+e.message));
        if(mode==='disconnect'){
          c.on('disconnect',fail);
          try{c.disconnect();process.stdout.write('returned')}catch(e){process.stdout.write('sync '+e.message)}
        }else{
          if(mode==='read')new Proxy(c.stdout,{}).on('data',fail);
          else new Proxy(c.stdin,{}).write('hi',fail);
          c.on('close',()=>process.stdout.write('closed'));
        }
      }
    \`);
    for(const mode of ['self','disconnect','read','write']){
      const c=cp.spawn('node',['/middle.js',mode]);
      let out='';
      c.stdout.on('data',b=>out+=b);
      await new Promise(resolve=>c.once('close',(...status)=>{events.push([out,...status]);resolve()}));
    }
    console.log(JSON.stringify(events));
  `;
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10000 },
  );
  expect(JSON.parse(output)).toEqual([
    ['', 0, null],
    ['returnedmiddle disconnect', 0, null],
    ['middle readclosed', 0, null],
    ['middle writeclosed', 0, null],
  ]);
}, 30000);

const abortBeforeExit = `
  const ctl=new AbortController();
  const c=fork('/leaf.js',[],{silent:true,execArgv:[],signal:ctl.signal});
  c.on('error',e=>say(e.code));
  for(const event of ['spawn','disconnect','exit','close'])c.on(event,()=>{
    say(event);
    if(event===when){ctl.abort();say('killed '+c.killed)}
  });
`;

it.each(['disconnect', 'spawn'])(
  'abort at fork %s reaches a live parent before exit',
  async (when) => {
    const refs = activeRefs();
    writeFileSync('/leaf.js', when === 'disconnect' ? 'process.disconnect()' : 'process.exit(0)');
    writeFileSync(
      '/middle.js',
      `
    const {fork}=require('child_process'),when=process.argv[2];
    const say=s=>process.stdout.write(s+';');
    ${abortBeforeExit}
  `,
    );
    const expected =
      when === 'disconnect'
        ? 'spawn;disconnect;ABORT_ERR;killed true;exit;close;'
        : 'spawn;ABORT_ERR;killed true;disconnect;exit;close;';
    const root = new NodeProcess();
    root.pid = 1;
    setActiveNodeProcessBootstrap(root);
    let direct = '';
    const start = new Function('fork', 'when', 'say', `${abortBeforeExit}return c`);
    const child = start(fork, when, (s: string) => {
      direct += `${s};`;
    }) as ReturnType<typeof fork>;
    await new Promise((resolve) => child.once('close', resolve));
    let nested = '';
    const middle = spawn('node', ['/middle.js', when]);
    middle.stdout.on('data', (b) => {
      nested += b;
    });
    const code = await new Promise((resolve) => middle.once('close', resolve));
    expect([direct, nested, code, activeRefs()]).toEqual([expected, expected, 0, refs]);
  },
);

it('the real deadline and signal remain live through disconnect and retire before exit', async () => {
  installTimerGlobals();
  const refs = activeRefs();
  const ctl = new AbortController();
  writeFileSync('/leaf.js', 'process.exit(0)');
  const c = fork('/leaf.js', [], {
    silent: true,
    execArgv: [],
    timeout: 60000,
    signal: ctl.signal,
  });
  const seen: unknown[] = [];
  for (const event of ['disconnect', 'exit'])
    c.once(event, () => {
      seen.push([event, activeRefs() - refs, getEventListeners(ctl.signal, 'abort').length]);
    });
  await new Promise((resolve) => c.once('close', resolve));
  // The child and its two pipes hold the parent until 'close'; the deadline's ref goes before 'exit'.
  expect(seen).toEqual([
    ['disconnect', 4, 1],
    ['exit', 3, 0],
  ]);
  expect(activeRefs()).toBe(refs);
});

it('a deadline expiring during disconnect reaches the child before exit', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    writeFileSync('/leaf.js', 'process.exit(0)');
    const c = fork('/leaf.js', [], { silent: true, execArgv: [], timeout: 25 });
    const seen: boolean[] = [];
    c.once('disconnect', () => {
      seen.push(c.killed);
      vi.advanceTimersByTime(25);
      seen.push(c.killed);
    });
    await new Promise((resolve) => c.once('close', resolve));
    expect(seen).toEqual([false, true]);
  } finally {
    vi.useRealTimers();
  }
});

it('a retired root cannot re-enter an overridden stdin destroy during private cleanup', async () => {
  installTimerGlobals();
  const refs = activeRefs();
  const ctl = new AbortController();
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/leaf.js', 'process.exit(0)');
  const c = fork('/leaf.js', [], {
    silent: true,
    execArgv: [],
    timeout: 60000,
    signal: ctl.signal,
  });
  c.stdin.destroy = () => {
    throw Error('retired parent');
  };
  c.once('spawn', () => root.exit(6));
  await turn();
  expectRetired(c);
  expect([activeRefs(), getEventListeners(ctl.signal, 'abort')]).toEqual([refs, []]);
});

it('fork cannot synthesize a refused spawn after disconnect when an exit hook throws', async () => {
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/leaf.js', 'process.exit(0)');
  const events: string[] = [];
  root.once('exit', () => {
    const c = fork('/leaf.js', [], { silent: true, execArgv: [] });
    for (const event of ['spawn', 'disconnect', 'exit', 'close'])
      c.on(event, () => events.push(event));
    throw Error('cancel');
  });
  expect(() => root.exit(4)).toThrow('cancel');
  Reflect.set(root, '_exiting', false);
  root.exitCode = 0;
  await turn();
  expect(events).toEqual(['disconnect', 'exit', 'close']);
});

it.each(['spawn', 'fork'])(
  '%s removes a live forwarding signal through its own listener API',
  async (method) => {
    const refs = activeRefs();
    writeFileSync('/leaf.js', 'process.exit(0)');
    const ctl = new AbortController();
    const other = () => {};
    ctl.signal.addEventListener('abort', other);
    const signal = {
      get aborted() {
        return ctl.signal.aborted;
      },
      addEventListener: ctl.signal.addEventListener.bind(ctl.signal),
      removeEventListener: ctl.signal.removeEventListener.bind(ctl.signal),
    } as AbortSignal;
    for (let n = 0; n < 3; n++) {
      const c =
        method === 'spawn'
          ? spawn('node', ['/leaf.js'], { signal })
          : fork('/leaf.js', [], { signal, silent: true, execArgv: [] });
      await new Promise((resolve) => c.once('close', resolve));
    }
    expect([getEventListeners(ctl.signal, 'abort'), activeRefs()]).toEqual([[other], refs]);
  },
);

it.each(['spawn', 'fork'])('%s exposes Node’s timeout and signal cleanup order', async (method) => {
  const ctl = new AbortController();
  const options = { signal: ctl.signal, timeout: 5000 };
  writeFileSync('/leaf.js', 'process.exit(0)');
  const c =
    method === 'spawn'
      ? spawn('node', ['/leaf.js'], options)
      : fork('/leaf.js', [], { ...options, silent: true, execArgv: [] });
  const seen: unknown[] = [['initial', c.listenerCount('exit')]];
  const record = (name: string) => seen.push([name, getEventListeners(ctl.signal, 'abort').length]);
  c.on('removeListener', (event) => {
    if (event === 'exit') record('removed');
  });
  c.prependListener('exit', () => record('prepend'));
  c.on('exit', () => record('exit'));
  await new Promise((resolve) => c.once('close', resolve));
  expect(seen).toEqual([
    ['initial', 2],
    ['prepend', 1],
    ['removed', 1],
    ['removed', 1],
    ['exit', 0],
  ]);
});

it.each(['spawn', 'fork'])(
  '%s reports a throwing signal removal to the live parent after stdin destruction',
  async (method) => {
    const refs = activeRefs();
    writeFileSync('/leaf.js', 'process.exit(0)');
    writeFileSync(
      '/middle.js',
      `
    const cp=require('child_process'),ctl=new AbortController();
    const signal={aborted:false,addEventListener:ctl.signal.addEventListener.bind(ctl.signal),
      removeEventListener(...args){
        ctl.signal.removeEventListener(...args);
        process.stdout.write(c.exitCode+':'+c.stdin.destroyed+';');
        throw Error('remove');
      }};
    process.once('uncaughtException',e=>process.stdout.write('caught '+e.message));
    const c=process.argv[2]==='spawn'?cp.spawn('node',['/leaf.js'],{signal}):cp.fork('/leaf.js',[],{signal,silent:true,execArgv:[]});
    for(const event of ['exit','close'])c.on(event,()=>process.stdout.write(event));
  `,
    );
    const middle = spawn('node', ['/middle.js', method]);
    let out = '';
    middle.stdout.on('data', (b) => {
      out += b;
    });
    const code = await new Promise((resolve) => middle.once('close', resolve));
    expect([code, out, activeRefs()]).toEqual([0, '0:true;caught remove', refs]);
  },
);
