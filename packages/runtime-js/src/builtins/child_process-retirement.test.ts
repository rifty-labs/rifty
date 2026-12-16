import { execFileSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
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
import { installTimerGlobals } from './timers.ts';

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
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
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

it('a message can retire a parent before a deferred terminal without late events', async () => {
  const refs = activeRefs();
  writeFileSync('/send.js', "process.send('done'); process.exit(0)");
  writeFileSync(
    '/receive.js',
    `
    const c=require('child_process').fork('/send.js',[],{silent:true,execArgv:[]});
    c.on('message',()=>process.exit(4));
    for (const event of ['disconnect','exit','close'])
      c.on(event,()=>require('fs').writeFileSync('/late',event));
  `,
  );
  const child = spawn('node', ['/receive.js']);
  expect(await new Promise((resolve) => child.once('close', resolve))).toBe(4);
  await turn();
  expect([existsSync('/late'), activeRefs()]).toEqual([false, refs]);
});

// Main's observable gaps against Node 24.16. The browser stream-core switch
// can bind each child's core independently of a proxy's receiver identity.
it('pins self SIGUSR2, disconnect timing and proxied pipe delivery', () => {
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
    ['', null, 'SIGUSR2'],
    ['sync disconnect', 0, null],
    'root read',
    ['', 0, null],
    'root write',
    ['closed', 0, null],
  ]);
}, 30000);
