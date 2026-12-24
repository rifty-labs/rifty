import { spawnSync } from 'node:child_process';
import { setImmediate as turn } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { writeFileSync } from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { readNodeProcessTerminal } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';

const previous = readActiveNodeProcessBootstrap();
afterEach(() => {
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
  resetSyncMirror();
});

it.each(['disconnect', 'end'])(
  'an exiting middle process cannot be re-entered via %s',
  async (method) => {
    const refs = activeRefs();
    writeFileSync(
      '/leaf.js',
      `
    process.stdin.on('data',()=>{});
    process.stdin.on('end',()=>{process.stdout.write('late');process.exit(3)});
    process.send('ready');
  `,
    );
    writeFileSync(
      '/middle.js',
      `
    const c=require('child_process').fork('/leaf.js',[],{silent:true,execArgv:[]});
    const late=()=>{process.exitCode=9;process.stdout.write('reentered')};
    c.on('disconnect',late);
    c.stdout.on('data',late);
    process.once('exit',()=>{
      if(process.argv[2]==='disconnect')c.disconnect();
      else c.stdin.end();
    });
    c.once('message',()=>process.exit(4));
  `,
    );
    const child = spawn('node', ['/middle.js', method]);
    let out = '';
    child.stdout.on('data', (b) => {
      out += b;
    });
    const status = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
    expect([status, out, activeRefs()]).toEqual([[4, null], '', refs]);
  },
);

it('finishes queued pipe cleanup when stdin close retires the root', async () => {
  const refs = activeRefs();
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/leaf.js', "process.stdout.write('tail');process.exit(0)");
  // No IPC: a fork's exit waits for its channel, behind the pipes' EOF.
  const c = spawn('node', ['/leaf.js']);
  const data: string[] = [];
  for (const pipe of [c.stdout, c.stderr]) pipe.on('data', (b) => data.push(String(b)));
  c.stdin.once('close', () => {
    try {
      root.exit(6);
    } catch (error) {
      if (error !== readNodeProcessTerminal(root)) throw error;
    }
  });
  await turn();
  expect([data, readNodeProcessTerminal(root)?.exitCode, activeRefs()]).toEqual([
    ['tail'],
    6,
    refs,
  ]);
  for (const pipe of [c.stdout, c.stderr])
    expect([pipe.destroyed, pipe.listenerCount('data')]).toEqual([true, 0]);
});

const sends = "process.send('a');process.send('b')";
const receive = `
  const say=s=>process.stdout.write(s+';');
  if(handled)process.on('uncaughtException',e=>say('caught '+e.message));
  const c=cp.fork('/send.js',[],{silent:true,execArgv:[]});
  c.on('message',m=>{say(m);if(m==='a')throw Error('first')});
`;

// The real host must receive the fatal error outside Vitest.
function runHost(source: string) {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `
    const {loadBuiltin}=await import(${JSON.stringify(new URL('./index.ts', import.meta.url).href)});
    const cp=loadBuiltin('child_process');
    loadBuiltin('fs').writeFileSync('/send.js',${JSON.stringify(sends)});
    ${source}
  `,
    ],
    { encoding: 'utf8', timeout: 10000 },
  );
}

it.each([true, false])(
  'root IPC reports the first throw before the next message (handled %s)',
  (handled) => {
    const result = runHost(`const handled=${handled};${receive}`);
    expect(result.status).toBe(handled ? 0 : 1);
    expect(result.stdout).toBe(handled ? 'a;caught first;b;' : 'a;');
    expect(result.stderr.includes('Error: first')).toBe(!handled);
  },
  30000,
);

it.each([true, false])(
  'nested IPC reports the first throw before the next message (handled %s)',
  async (handled) => {
    writeFileSync('/send.js', sends);
    writeFileSync('/middle.js', `const cp=require('child_process'),handled=${handled};${receive}`);
    const c = spawn('node', ['/middle.js']);
    let out = '';
    let err = '';
    c.stdout.on('data', (b) => {
      out += b;
    });
    c.stderr.on('data', (b) => {
      err += b;
    });
    const status = await new Promise((resolve) => c.once('close', (...args) => resolve(args)));
    expect(status).toEqual([handled ? 0 : 1, null]);
    expect(out).toBe(handled ? 'a;caught first;b;' : 'a;');
    expect(err.includes('Error: first')).toBe(!handled);
  },
);

it('a queued fork event reports a throw before work queued by its listener', () => {
  const result = runHost(`
    const seen=[],reported={};
    process.on('uncaughtException',e=>seen.push(e.message));
    const names=['spawn','disconnect','exit','close','resume','abort'];
    for(const name of names){
      const c=cp.fork('/send.js',[],{silent:true,execArgv:[],signal:name==='abort'?AbortSignal.abort():undefined});
      const target=name==='resume'?c.stdout:c;
      target.once(name==='abort'?'error':name,()=>{
        queueMicrotask(()=>{reported[name]=seen.filter(e=>e===name).length});
        throw Error(name);
      });
    }
    process.once('beforeExit',()=>console.log(JSON.stringify(reported)));
  `);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    spawn: 1,
    disconnect: 1,
    exit: 1,
    close: 1,
    resume: 1,
    abort: 1,
  });
}, 30000);

it('a root exit from a pipe callback does not escape to the host', () => {
  const result = runHost(`
    const {NodeProcess}=await import(${JSON.stringify(new URL('./process.ts', import.meta.url).href)});
    const {setActiveNodeProcessBootstrap}=await import(${JSON.stringify(new URL('./process-bootstrap-identity.ts', import.meta.url).href)});
    const root=new NodeProcess();root.pid=1;setActiveNodeProcessBootstrap(root);
    process.on('uncaughtException',e=>console.log('leaked',e.code));
    root.on('exit',code=>console.log('root',code));
    loadBuiltin('fs').writeFileSync('/output.js',"process.stdout.write('data')");
    cp.fork('/output.js',[],{silent:true,execArgv:[]}).stdout.on('data',()=>root.exit(6));
  `);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('root 6\n');
}, 30000);
