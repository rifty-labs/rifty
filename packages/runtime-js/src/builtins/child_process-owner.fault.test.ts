import { execFileSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { fork, spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { existsSync, writeFileSync } from './fs.ts';

import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { NodeProcess } from './process.ts';

afterEach(() => {
  resetSyncMirror();
  Reflect.deleteProperty(globalThis, 'sharedSignal');
});

it('a root resume listener exception reaches the realm trap once', () => {
  // A separate realm so Vitest never handles the expected uncaught exception.
  const source = `
    const {loadBuiltin}=await import(${JSON.stringify(new URL('./index.ts', import.meta.url).href)});
    loadBuiltin('fs').writeFileSync('/leaf.js',"process.stdout.write('data');process.exit(0)");
    process.on('uncaughtException',err=>console.log(err.message));
    const child=loadBuiltin('child_process').spawn('node',['/leaf.js']);
    child.stdout.on('resume',()=>{throw Error('resume')});
    child.on('exit',()=>console.log('exit'));
    child.on('close',()=>console.log('close'));
  `;
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10000 },
  );
  expect(result).toBe('exit\nresume\n');
}, 30000);

it.each(['live', 'retire', 'natural'])(
  'a shared abort signal loses only the nested registration (%s)',
  async (mode) => {
    const refs = activeRefs();
    const controller = new AbortController();
    const unrelated = () => {};
    controller.signal.addEventListener('abort', unrelated);
    Reflect.set(globalThis, 'sharedSignal', controller.signal);
    writeFileSync(
      '/leaf.js',
      mode === 'natural' ? '' : "process.stdout.write('ready');setInterval(()=>{},1000)",
    );
    writeFileSync(
      '/middle.js',
      `
    const child=require('child_process').spawn('node',['/leaf.js'],{signal:globalThis.sharedSignal});
    child.stdout.once('data',()=>process.send('ready'));
    child.on('error',e=>{
      require('fs').writeFileSync('/error',e.code);
      process.stdout.write([e.code,e.cause,Function('return process')()===process].join(':'));
    });
    child.on('exit',(code,signal)=>process.stdout.write('/'+(signal??code)));
  `,
    );
    const child = fork('/middle.js', [], { silent: true, execArgv: [] });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    let registered = 0;
    child.once('message', () => {
      registered = getEventListeners(controller.signal, 'abort').length;
      if (mode === 'live') controller.abort('why');
      else child.kill();
    });
    const status = await new Promise<unknown[]>((resolve) =>
      child.on('close', (...args) => resolve(args)),
    );
    expect(status).toEqual(mode === 'retire' ? [null, 'SIGTERM'] : [0, null]);
    const remaining = getEventListeners(controller.signal, 'abort');
    controller.abort('late');
    expect(registered).toBe(mode === 'natural' ? 0 : 2);
    expect([out, existsSync('/error'), remaining, activeRefs()]).toEqual([
      mode === 'live' ? 'ABORT_ERR:why:true/SIGTERM' : mode === 'natural' ? '/0' : '',
      mode === 'live',
      [unrelated],
      refs,
    ]);
  },
);

it('a pre-aborted spawn has no error delivery after its owner exits', async () => {
  writeFileSync('/leaf.js', '');
  writeFileSync(
    '/middle.js',
    `
    const child=require('child_process').spawn('node',['/leaf.js'],{signal:AbortSignal.abort()});
    child.on('error',()=>require('fs').writeFileSync('/late','bad'));
    process.exit(3);
  `,
  );
  const child = spawn('node', ['/middle.js']);
  expect(await new Promise((resolve) => child.on('close', resolve))).toBe(3);
  expect(existsSync('/late')).toBe(false);
});

it('a retiring sibling cannot suppress a live parent’s abort exception', async () => {
  const controller = new AbortController();
  Reflect.set(globalThis, 'sharedSignal', controller);
  writeFileSync('/leaf.js', "process.stdout.write('ready');setInterval(()=>{},1000)");
  writeFileSync('/sibling.js', "process.on('exit',()=>globalThis.sharedSignal.abort('stop'))");
  writeFileSync(
    '/middle.js',
    `
    process.on('uncaughtException', e=>process.stdout.write([e.code,e.cause,Function('return process')()===process].join(':')));
    const c=require('child_process').spawn('node',['/leaf.js'],{signal:globalThis.sharedSignal.signal});
    c.stdout.once('data',()=>process.send('ready'));
  `,
  );
  const child = fork('/middle.js', [], { silent: true, execArgv: [] });
  let out = '';
  child.stdout.on('data', (b) => {
    out += b;
  });
  child.once('message', () => spawn('node', ['/sibling.js']));
  expect(await new Promise((resolve) => child.on('close', resolve))).toBe(0);
  expect(out).toBe('ABORT_ERR:stop:true');
});

it('a delegated signal cannot re-enter a retired parent or throw from native teardown', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  let removes = 0;
  Reflect.set(globalThis, 'sharedSignal', {
    get aborted() {
      return signal.aborted;
    },
    get reason() {
      return signal.reason;
    },
    addEventListener: signal.addEventListener.bind(signal),
    removeEventListener() {
      removes++;
      throw Error('guest cleanup');
    },
  });
  writeFileSync('/leaf.js', "process.stdout.write('ready');setInterval(()=>{},1000)");
  writeFileSync(
    '/middle.js',
    `
    const c=require('child_process').spawn('node',['/leaf.js'],{signal:globalThis.sharedSignal});
    c.stdout.once('data',()=>process.send('ready'));
    c.on('error',()=>require('fs').writeFileSync('/late','bad'));
  `,
  );
  const child = fork('/middle.js', [], { silent: true, execArgv: [] });
  child.on('message', () => child.kill());
  const result = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
  controller.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect([result, removes, existsSync('/late')]).toEqual([[null, 'SIGTERM'], 0, false]);
});

it('a root data throw preserves buffered tails and one close after both ends', () => {
  const source = `
    const {loadBuiltin}=await import(${JSON.stringify(new URL('./index.ts', import.meta.url).href)});
    loadBuiltin('fs').writeFileSync('/leaf.js',"for(const s of [process.stdout,process.stderr]){s.write('a');s.write('b')}process.exit(0)");
    const events=[];
    process.on('uncaughtException',e=>events.push('caught:'+e.message));
    const child=loadBuiltin('child_process').spawn('node',['/leaf.js']);
    for(const name of ['stdout','stderr']){
      let bytes='';
      const pipe=child[name];
      pipe.once('data',b=>{bytes+=b;throw Error(name)});
      pipe.on('data',b=>bytes+=b);
      pipe.on('end',()=>events.push(name+':'+bytes));
    }
    child.on('exit',()=>events.push('exit'));
    child.on('close',()=>events.push('close'));
    process.on('exit',()=>console.log(JSON.stringify(events)));
  `;
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10000 },
  );
  const events: string[] = JSON.parse(result);
  expect(events.pop()).toBe('close');
  expect(events.sort()).toEqual([
    'caught:stderr',
    'caught:stdout',
    'exit',
    'stderr:ab',
    'stdout:ab',
  ]);
}, 30000);

it.each(['fatal', 'listener'])(
  'a throwing diagnostic cannot replace the child terminal (%s)',
  async (mode) => {
    for (const hostile of [false, true]) {
      writeFileSync(
        '/fatal.js',
        `
      const e=Error('original');
      for(const key of ${hostile ? "['stack','name','message',Symbol.toPrimitive,'toString']" : "['stack']"})
        Object.defineProperty(e,key,{get(){throw Error('getter')}});
      const fail=()=>{throw e};
      if(process.argv[2]==='listener'){
        process.once('uncaughtException',fail);
        setImmediate(()=>{throw Error('first')});
      }else setImmediate(fail);
    `,
      );
      const child = spawn('node', ['/fatal.js', mode]);
      let err = '';
      child.stderr.on('data', (b) => {
        err += b;
      });
      const status = await new Promise((resolve) =>
        child.once('close', (...args) => resolve(args)),
      );
      expect(status).toEqual([mode === 'listener' ? 7 : 1, null]);
      expect(err).not.toContain('getter');
      if (!hostile) expect(err).toContain('Error: original');
    }
  },
);

it('an exiting sibling delivers a root abort listener on the root bootstrap', async () => {
  const previous = readActiveNodeProcessBootstrap();
  const host = globalThis.process;
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  try {
    const controller = new AbortController();
    Reflect.set(globalThis, 'sharedSignal', controller);
    writeFileSync('/leaf.js', "process.stdout.write('ready');setInterval(()=>{},1000)");
    writeFileSync('/sibling.js', "process.on('exit',()=>globalThis.sharedSignal.abort('why'))");
    const child = spawn('node', ['/leaf.js'], { signal: controller.signal });
    const events: unknown[] = [];
    child.once('error', (err) =>
      events.push([
        (err as NodeJS.ErrnoException).code,
        (err as Error).cause,
        globalThis.process === host,
        readActiveNodeProcessBootstrap()?.process === root,
      ]),
    );
    child.stdout.once('data', () => spawn('node', ['/sibling.js']));
    await new Promise<void>((resolve) =>
      child.once('close', (code, sig) => {
        events.push([code, sig]);
        resolve();
      }),
    );
    expect(events).toEqual([
      ['ABORT_ERR', 'why', true, true],
      [null, 'SIGTERM'],
    ]);
  } finally {
    setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
  }
});
