import { execFileSync } from 'node:child_process';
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
import { readNodeProcessTerminal } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';

const previous = readActiveNodeProcessBootstrap();
afterEach(() => {
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
  resetSyncMirror();
});

it.each(['pre', 'live', 'ordinary'])(
  'file entry respects cancellation observed at launch (%s)',
  async (mode) => {
    const refs = activeRefs();
    writeFileSync('/leaf.js', "require('fs').writeFileSync('/marker','entered');process.exit(0)");
    const ctl = new AbortController();
    if (mode === 'pre') ctl.abort(mode);
    const child = spawn('node', ['/leaf.js'], { signal: ctl.signal });
    const events: unknown[] = [];
    child.on('spawn', () => events.push('spawn'));
    child.on('error', (err) =>
      events.push([(err as NodeJS.ErrnoException).code, (err as Error).cause]),
    );
    child.on('exit', (...args) => events.push(['exit', ...args]));
    const closed = new Promise<void>((resolve) =>
      child.on('close', (...args) => {
        events.push(['close', ...args]);
        resolve();
      }),
    );
    if (mode === 'live') ctl.abort(mode);
    await closed;
    const status = mode === 'ordinary' ? [0, null] : [null, 'SIGTERM'];
    const error = ['ABORT_ERR', mode];
    const before =
      mode === 'ordinary' ? ['spawn'] : mode === 'pre' ? ['spawn', error] : [error, 'spawn'];
    expect(events).toEqual([...before, ['exit', ...status], ['close', ...status]]);
    expect(existsSync('/marker')).toBe(mode === 'ordinary');
    expect(activeRefs()).toBe(refs);
  },
);

it.each(['pre', 'live', 'ended'])(
  'root exit stops error delivery but still retires the aborted process (%s)',
  async (mode) => {
    const refs = activeRefs();
    const root = new NodeProcess();
    root.pid = 1;
    setActiveNodeProcessBootstrap(root);
    const ctl = new AbortController();
    if (mode === 'pre') ctl.abort();
    writeFileSync('/hold.js', 'setInterval(()=>{},1000)');
    const child = spawn('node', ['/hold.js'], { signal: ctl.signal });
    const errors: unknown[] = [];
    child.on('error', (error) => {
      errors.push((error as NodeJS.ErrnoException).code);
      root.exit(6);
    });
    if (mode === 'ended') expect(() => root.exit(6)).toThrow();
    if (mode !== 'pre') ctl.abort();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(errors).toEqual(mode === 'ended' ? [] : ['ABORT_ERR']);
    expect(readNodeProcessTerminal(root)?.exitCode).toBe(6);
    expect(child.signalCode).toBe('SIGTERM');
    expect(activeRefs()).toBe(refs);
  },
);

it.each(['now', 'spawn'])(
  'a live signal leaves early fork IPC and stdin intact (%s)',
  async (timing) => {
    writeFileSync(
      '/ipc.js',
      `
    process.stdin.on('data',b=>process.stdout.write(b));
    process.stdin.on('end',()=>process.stdout.write('end'));
    process.once('message',m=>{process.send(m);process.disconnect()});
  `,
    );
    const ctl = new AbortController();
    const child = fork('/ipc.js', [], { silent: true, execArgv: [], signal: ctl.signal });
    const messages: unknown[] = [];
    let out = '';
    child.stdout.on('data', (b) => {
      out += b;
    });
    child.on('message', (m) => messages.push(m));
    const send = () => {
      child.send?.('go');
      child.stdin.end('input');
    };
    if (timing === 'now') send();
    else child.once('spawn', send);
    const status = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
    expect([status, out, messages]).toEqual([[0, null], 'inputend', ['go']]);
  },
);

it('a synchronous forwarding signal throws to its caller only in the launching process', () => {
  // Isolate the real host uncaughtException handler from Vitest.
  const source = `
    import {EventEmitter} from 'node:events';
    const {loadBuiltin}=await import(${JSON.stringify(new URL('./index.ts', import.meta.url).href)});
    const fs=loadBuiltin('fs'),cp=loadBuiltin('child_process');
    fs.writeFileSync('/leaf.js',"process.stdout.write('ready');setInterval(()=>{},1000)");
    fs.writeFileSync('/sibling.js',"process.on('exit',()=>globalThis.abortFromHere())");
    const rows=[];
    for(const cross of [false,true])for(const throws of [false,true]){
      const events=[],bus=new EventEmitter(),controller=new AbortController();
      const signal={get aborted(){return controller.signal.aborted},get reason(){return controller.signal.reason},
        addEventListener:bus.once.bind(bus),removeEventListener:bus.off.bind(bus)};
      globalThis.abortFromHere=()=>{
        controller.abort('why');
        try{bus.emit('abort');events.push('returned')}catch(e){events.push('sync '+(e.code||e.message))}
      };
      const host=process;
      const caught=e=>events.push(['root',e.code||e.message,process===host]);
      host.on('uncaughtException',caught);
      const c=cp.spawn('node',['/leaf.js'],{signal});
      if(throws)c.on('error',e=>{events.push(['listener',e.code||e.message,process===host]);throw Error('listener')});
      c.stdout.once('data',()=>cross?cp.spawn('node',['/sibling.js']):globalThis.abortFromHere());
      await new Promise(resolve=>c.on('close',resolve));
      await new Promise(resolve=>setImmediate(resolve));
      host.off('uncaughtException',caught);
      rows.push(events);
    }
    console.log(JSON.stringify(rows));
  `;
  const result = execFileSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', source],
    { encoding: 'utf8', timeout: 10000 },
  );
  const listeners = [
    ['listener', 'ABORT_ERR', true],
    ['listener', 'listener', true],
  ];
  expect(JSON.parse(result)).toEqual([
    ['sync ABORT_ERR'],
    [...listeners, 'sync listener'],
    ['returned', ['root', 'ABORT_ERR', true]],
    [...listeners, 'returned', ['root', 'listener', true]],
  ]);
}, 30000);
