import { globalProcessManager } from '@riftydev/kernel';
import { afterEach, expect, it } from 'vitest';
import './index.ts';
import { activeRefs } from '../internal/event-loop-keepalive.ts';
import { fork, spawn } from './child_process.ts';
import { trackEntryEvaluation } from './entry-unsettled-await.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { existsSync, readFileSync, stat, writeFileSync } from './fs.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { beginNodeProcessNaturalExit } from './process-lifecycle-events.ts';
import { NodeProcess } from './process.ts';
import { setImmediate } from './timers.ts';

const previous = readActiveNodeProcessBootstrap();
afterEach(() => {
  resetSyncMirror();
  setActiveNodeProcessBootstrap(previous?.process ?? null, previous?.federated);
});

function observe(child: ReturnType<typeof spawn>) {
  let out = '';
  let err = '';
  const events: unknown[] = [];
  child.stdout.on('data', (b) => {
    out += String(b);
  });
  child.stderr.on('data', (b) => {
    err += String(b);
  });
  child.on('exit', (code, sig) => events.push(['exit', code, sig]));
  const closed = new Promise<void>((resolve) =>
    child.on('close', (code, sig) => {
      events.push(['close', code, sig]);
      resolve();
    }),
  );
  return {
    closed,
    events,
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

const turn = () => new Promise<void>((resolve) => setImmediate(() => resolve()));

it.each(['exit', 'throw'])(
  'joins only the ending child (%s), leaving parent and sibling requests live',
  async (mode) => {
    const parent = new NodeProcess();
    parent.pid = 1;
    setActiveNodeProcessBootstrap(parent);
    const refs = activeRefs();
    writeFileSync(
      '/sibling.js',
      `
    const fs = require('fs');
    process.stdout.write(process.pid + '/' + process.ppid + ';');
    fs.stat('/sibling.js', err => {
      if (err) throw err;
      process.stdout.write('stat:' + (Function('return process')() === process));
    });
  `,
    );
    writeFileSync(
      '/child.js',
      `
    const fs = require('fs');
    const late = () => fs.writeFileSync('/stray', 'late');
    process.stdout.write(process.pid + '/' + process.ppid + ';');
    fs.writeFile('/submitted', 'joined', late);
    setImmediate(late);
    process.stdout.write('before;', () => {
      process.stderr.write('last;', late);
      ${mode === 'exit' ? 'process.exit(6)' : "throw Error('own-fault')"}
    });
  `,
    );
    const sibling = spawn('node', ['/sibling.js']);
    const live = observe(sibling);
    const child = fork('/child.js', [], { silent: true, execArgv: [] });
    const dead = observe(child);
    const parentStats: unknown[] = [];
    stat('/child.js', (err: unknown) => parentStats.push(err));
    expect(new Set([parent.pid, sibling.pid, child.pid]).size).toBe(3);
    await Promise.all([live.closed, dead.closed]);
    await turn();
    expect(parentStats).toEqual([null]);
    expect(live.out).toBe(`${sibling.pid}/1;stat:true`);
    expect(live.events).toEqual([
      ['exit', 0, null],
      ['close', 0, null],
    ]);
    const code = mode === 'exit' ? 6 : 1;
    expect(dead.events).toEqual([
      ['exit', code, null],
      ['close', code, null],
    ]);
    expect(dead.out).toBe(`${child.pid}/1;before;`);
    if (mode === 'exit') expect(dead.err).toBe('last;');
    else expect(dead.err).toContain('last;Error: own-fault');
    expect(readFileSync('/submitted', 'utf8')).toBe('joined');
    expect(existsSync('/stray')).toBe(false);
    expect(activeRefs()).toBe(refs);
  },
);

it('cancels a child completion between its operation and poll, without losing the parent completion', async () => {
  writeFileSync(
    '/poll.js',
    `
    const fs = require('fs');
    fs.writeFile('/done', 'ok', () => fs.writeFileSync('/late', 'bad'));
    setImmediate(() => {
      process.stdout.write(fs.readFileSync('/done','utf8'));
      process.exit(4);
    });
  `,
  );
  const child = observe(spawn('node', ['/poll.js']));
  const stats: unknown[] = [];
  stat('/poll.js', (err: unknown) => stats.push(err));
  await child.closed;
  await turn();
  expect(child.out).toBe('ok');
  expect(child.events).toEqual([
    ['exit', 4, null],
    ['close', 4, null],
  ]);
  expect(stats).toEqual([null]);
  expect(existsSync('/late')).toBe(false);
});

it('leaves a root evaluation pending across a natural child exit', async () => {
  const root = new NodeProcess();
  root.pid = 1;
  setActiveNodeProcessBootstrap(root);
  const settle = trackEntryEvaluation(() => '');
  try {
    writeFileSync(
      '/natural.js',
      "process.exitCode = '8'; process.on('exit', n => process.stdout.write(String(n)))",
    );
    const child = observe(spawn('node', ['/natural.js']));
    await child.closed;
    expect(root.exitCode).toBeUndefined();
    beginNodeProcessNaturalExit(root);
    expect(root.exitCode).toBe(13);
    expect(child.out).toBe('8');
    expect(child.events).toEqual([
      ['exit', 8, null],
      ['close', 8, null],
    ]);
  } finally {
    settle();
  }
});

it('aborts a never-settling entry and retires its listeners and timers', async () => {
  const refs = activeRefs();
  writeFileSync(
    '/pending.js',
    `
    process.on('message', () => require('fs').writeFileSync('/late', 'bad'));
    setInterval(() => {}, 1000);
    process.send('started');
    return new Promise(() => {});
  `,
  );
  const child = fork('/pending.js', [], { silent: true, execArgv: [] });
  const result = observe(child);
  child.once('message', () => {
    child.kill();
    child.send?.('late');
  });
  await result.closed;
  await turn();
  expect(result.events).toEqual([
    ['exit', null, 'SIGTERM'],
    ['close', null, 'SIGTERM'],
  ]);
  expect(existsSync('/late')).toBe(false);
  expect(child.inboundIpc.listenerCount('signal')).toBe(0);
  expect(child.inboundIpc.listenerCount('childMessage')).toBe(0);
  expect(activeRefs()).toBe(refs);
});

it('skips entry when its kernel record died before dispatch', async () => {
  writeFileSync('/never.js', "require('fs').writeFileSync('/stray', 'late')");
  const child = spawn('node', ['/never.js']);
  const result = observe(child);
  expect(globalProcessManager.kill(child.pid)).toBe(true);
  await result.closed;
  await turn();
  expect(result.events).toEqual([
    ['exit', null, 'SIGTERM'],
    ['close', null, 'SIGTERM'],
  ]);
  expect(existsSync('/stray')).toBe(false);
});

it('an eager parent exit retires its queued descendant before entry', async () => {
  const refs = activeRefs();
  writeFileSync('/never.js', "require('fs').writeFileSync('/stray', 'late')");
  writeFileSync(
    '/early.js',
    `
    const c = require('child_process').spawn('node',['/never.js']);
    c.on('exit', () => require('fs').writeFileSync('/stray', 'listener'));
    process.exit(3);
  `,
  );
  const result = observe(spawn('node', ['/early.js']));
  await result.closed;
  await turn();
  expect(result.events).toEqual([
    ['exit', 3, null],
    ['close', 3, null],
  ]);
  expect(existsSync('/stray')).toBe(false);
  expect(activeRefs()).toBe(refs);
});

it('does not let an inline input listener throw into the writer', async () => {
  writeFileSync(
    '/input.js',
    `
    process.stdin.on('data', () => { throw Error('reader-fault'); });
    process.send('ready');
  `,
  );
  const child = fork('/input.js', [], { silent: true, execArgv: [] });
  const result = observe(child);
  const writes: unknown[] = [];
  child.once('message', () => child.stdin.write('input', (error) => writes.push(error)));
  await result.closed;
  expect(result.events).toEqual([
    ['exit', 1, null],
    ['close', 1, null],
  ]);
  expect(result.err).toContain('Error: reader-fault');
  expect(writes).toEqual([null]);
});

it('drops the submitted fd completion when a signal kills the child before the pool turn', async () => {
  writeFileSync(
    '/kill.js',
    `
    const fs = require('fs');
    const fd = fs.openSync('/file', 'w');
    fs.write(fd, 'data', () => fs.writeFileSync('/stray', 'late'));
    process.send('submitted');
    return new Promise(() => {});
  `,
  );
  const child = fork('/kill.js', [], { silent: true, execArgv: [] });
  const result = observe(child);
  child.on('message', () => child.kill());
  await result.closed;
  // Later submission through the same poll queue.
  await new Promise<void>((resolve, reject) =>
    stat('/kill.js', (err: unknown) => (err ? reject(err) : resolve())),
  );
  expect(existsSync('/stray')).toBe(false);
});
