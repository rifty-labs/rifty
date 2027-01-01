import { setTimeout as hostTurn } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { fork, spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { writeFileSync } from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { readNodeProcessTerminal } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';

/** The turn of a fork's last messages, its channel's end, its exit. */
const turn = async () => {
  for (let i = 0; i < 3; i++) await hostTurn(0);
};

const previous = readActiveNodeProcessBootstrap();
afterEach(() => {
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
  resetSyncMirror();
});

const leaf = `
  process.stdin.on('data',()=>process.stdout.write('pong'));
  process.stdin.on('end',()=>{
    if(process.argv[2]==='end')process.stdout.write('reply');
    process.exit(3);
  });
  process.send('ready');
`;
const parent = `
  const ctl=new AbortController();
  const c=fork('/leaf.js',[action],{silent:true,execArgv:[],signal:ctl.signal});
  c.on('error',e=>{say(e.code);if(!cancel)process.exitCode=9});
  if(action==='disconnect')c.on('disconnect',()=>{say('disconnect');process.exitCode=9});
  if(action==='clear'){
    c.once('disconnect',()=>c.stdin.end());
    c.once('exit',(code,sig)=>say('exit '+(sig||code)));
  }
  if(action==='end')c.stdout.on('data',b=>say(String(b)));
  if(action==='end'||action==='abort')c.on('exit',(code,sig)=>say('exit '+(sig||code)));
  c.once('message',()=>{
    process.once('exit',()=>{
      say('hook');
      if(action==='disconnect'){c.disconnect();say('connected '+c.connected)}
      if(action==='clear'){process._exiting=false;c.disconnect()}
      if(action==='abort')ctl.abort();
      if(action==='write')c.stdin.write('ping');
      if(action==='end')c.stdin.end();
      say('after');
      if(cancel)throw Error('cancel');
    });
    if(!cancel)return process.exit(4);
    try{process.exit(4)}catch(e){say(e.message)}
    if(action==='clear')process.exitCode=0;
    if(action==='disconnect'||action==='write'){
      process._exiting=false;
      process.exitCode=0;
      if(action==='write')c.stdout.on('data',b=>say(String(b)));
      c.stdin.end();
    }
  });
`;

// Node 24.16.0 refuses the disconnect tick even when the hook throws.
// Its later ERR_IPC_DISCONNECTED on channel EOF is a separate gap (child-lifecycle-gaps).
const cases = [
  ['disconnect', false, 4, 'hook;connected false;after;'],
  ['end', false, 4, 'hook;after;'],
  ['abort', false, 9, 'hook;ABORT_ERR;after;'],
  ['abort', true, 4, 'hook;ABORT_ERR;after;cancel;exit SIGTERM;'],
  ['end', true, 4, 'hook;after;cancel;reply;exit 3;'],
  ['write', true, 0, 'hook;after;cancel;pong;'],
  ['clear', true, 0, 'hook;after;cancel;exit 3;'],
  ['disconnect', true, 0, 'hook;connected false;after;cancel;'],
] as const;

it.each(cases)('root exit hook calls %s (cancel %s)', async (action, cancel, code, trace) => {
  const refs = activeRefs();
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/leaf.js', leaf);
  let out = '';
  const start = new Function('process', 'fork', 'action', 'cancel', 'say', `${parent}return c`);
  const child = start(root, fork, action, cancel, (s: string) => {
    out += `${s};`;
  }) as ReturnType<typeof fork>;
  await turn();
  // Disconnect alone leaves a live leaf waiting on stdin on both main and this branch.
  if (action === 'disconnect' && !cancel) child.kill();
  await turn();
  // Node 24.16.0: the killed leaf's 'exit' comes 0.6–0.8 ms after 'cancel', once it is dead (ADR-0749).
  if (action === 'abort' && cancel) await vi.waitFor(() => expect(out).toBe(trace));
  expect([readNodeProcessTerminal(root)?.exitCode ?? root.exitCode, out, activeRefs()]).toEqual([
    code,
    trace,
    refs,
  ]);
});

it.each(cases)('nested exit hook calls %s (cancel %s)', async (action, cancel, code, trace) => {
  const refs = activeRefs();
  writeFileSync('/leaf.js', leaf);
  writeFileSync(
    '/middle.js',
    `
    const {fork}=require('child_process');
    const action=process.argv[2],cancel=process.argv[3]==='true';
    const say=s=>process.stdout.write(s+';');
    ${parent}
  `,
  );
  const child = spawn('node', ['/middle.js', action, String(cancel)]);
  let out = '';
  child.stdout.on('data', (b) => {
    out += b;
  });
  const status = await new Promise((resolve) => child.once('close', (...args) => resolve(args)));
  expect([status, out, activeRefs()]).toEqual([[code, null], trace, refs]);
});

it('a later root tick cannot overtake disconnect and kill a leaf awaiting EOF', async () => {
  const refs = activeRefs();
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  writeFileSync('/leaf.js', leaf);
  const c = fork('/leaf.js', [], { silent: true, execArgv: [] });
  let disconnected = false;
  const finish = () => {
    disconnected = true;
    c.stdin.end();
  };
  c.once('disconnect', finish);
  c.once('message', () =>
    root.nextTick(() => {
      c.disconnect?.();
      root.nextTick(() => {
        if (disconnected) return;
        c.off('disconnect', finish);
        c.kill();
      });
    }),
  );
  const status = await new Promise((resolve) => c.once('exit', (...args) => resolve(args)));
  await turn();
  expect([status, disconnected, activeRefs()]).toEqual([[3, null], true, refs]);
});

const disconnectOnFirst = `
  const c=fork('/two.js',[],{silent:true,execArgv:[]});
  c.on('message',m=>{
    say(m);
    if(m==='one'){c.disconnect();say('returned '+c.connected)}
  });
  c.on('disconnect',()=>say('disconnect'));
  c.on('exit',code=>say('exit '+code));
`;

it.each(['root', 'nested'])(
  '%s parent disconnects between accepted messages, in Node order (24.16.0)',
  async (layer) => {
    const refs = activeRefs();
    writeFileSync('/two.js', "process.send('one');process.send('two');process.exit(0)");
    let out = '';
    if (layer === 'root') {
      const root = new NodeProcess();
      root.pid = 1;
      setActiveNodeProcessBootstrap(root);
      const start = new Function('fork', 'say', disconnectOnFirst);
      start(fork, (s: string) => {
        out += `${s};`;
      });
    } else {
      writeFileSync(
        '/parent.js',
        `
      const {fork}=require('child_process');
      const say=s=>process.stdout.write(s+';');
      ${disconnectOnFirst}
    `,
      );
      const child = spawn('node', ['/parent.js']);
      child.stdout.on('data', (b) => {
        out += b;
      });
      const status = await new Promise((resolve) =>
        child.once('close', (...args) => resolve(args)),
      );
      expect(status).toEqual([0, null]);
    }
    await turn();
    expect([out, activeRefs()]).toEqual(['one;returned false;two;disconnect;exit 0;', refs]);
  },
);
