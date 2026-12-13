import { execFileSync } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { fork, spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { existsSync, writeFileSync } from './fs.ts';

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
