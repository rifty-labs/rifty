import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
/** The last flush a Worker is asked: it frees its storage, answers and ends its realm in one turn, or runs on. */
import type { OpfsStorage } from '@riftydev/vfs/internal/opfs';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { ToolchainWorkerMessage } from './protocol.ts';

const NOTHING_FAILED = { total: 0, failures: [] };
const done: string[] = [];
let hear: (event: { data: unknown }) => Promise<void>;
let landed: () => void;

/** Memory for the disk: what it holds unsaved is `pending`, as `OpfsFsSync` tells it. */
class Store extends MemoryFsSync {
  pending = false;
  override writeFileSync(...args: Parameters<MemoryFsSync['writeFileSync']>): void {
    super.writeFileSync(...args);
    this.pending = true;
  }
  async flush() {
    await new Promise<void>((resolve) => {
      landed = resolve;
    });
    this.pending = false;
    return NOTHING_FAILED;
  }
  release(): boolean {
    done.push(this.pending ? 'kept' : 'freed');
    return !this.pending;
  }
}
const store = new Store();

beforeAll(async () => {
  vi.stubGlobal('close', () => done.push('closed'));
  vi.stubGlobal('self', {
    name: '',
    postMessage: (message: ToolchainWorkerMessage) => {
      if (message.type !== 'fs-result') return;
      done.push(message.ended ? 'last answer' : 'answer');
      if (!message.result.ok) done.push(message.result.error.message);
    },
    addEventListener: (_: string, listener: typeof hear) => {
      hear = listener;
    },
  });
  const { bootRuntimeWorker } = await import('./runtime-worker-boot.ts');
  const opfs = {
    isSupported: () => true,
    acquireRoot: async () => ({}),
    install: async () => setSyncMirror(store),
  } as unknown as OpfsStorage;
  // The first stop ends the program at its bound; one asked again finds it dead.
  let stops = 0;
  const cut = () =>
    stops++ === 0
      ? Promise.reject(new Error('the program was ended with fs calls in flight'))
      : Promise.resolve();
  await bootRuntimeWorker(
    { load: () => Promise.reject(new Error('no program')) },
    opfs,
    undefined,
    cut,
  ).backend;
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  done.length = 0;
  store.writeFileSync('/a', new Uint8Array(1));
});

const flush = async (last: boolean) => {
  const answered = hear({
    data: { type: 'fs', request: { id: 1, op: 'flush', ...(last ? { last } : {}) } },
  });
  await vi.waitFor(() => expect(landed).toBeDefined());
  return answered;
};

it('nothing left to save: freed, answered and closed with no turn between', async () => {
  const answered = flush(true);
  await new Promise((resolve) => setImmediate(resolve));
  const turns: string[] = [];
  setImmediate(() => turns.push(...done));
  landed();
  await answered;
  expect(done).toEqual(['freed', 'last answer', 'closed']);
  await new Promise((resolve) => setImmediate(resolve));
  expect(turns).toEqual(done); // the first turn after the disk's
});

it('a write in the turn of the answer: the Worker answers and runs on', async () => {
  const answered = flush(true);
  await new Promise((resolve) => setImmediate(resolve));
  landed();
  // The program's own job, right behind the disk's.
  queueMicrotask(() => queueMicrotask(() => store.writeFileSync('/late', new Uint8Array(1))));
  await answered;
  expect(done).toEqual(['kept', 'answer']);
});

it('an ordinary flush ends nothing', async () => {
  const answered = flush(false);
  await new Promise((resolve) => setImmediate(resolve));
  landed();
  await answered;
  expect(done).toEqual(['answer']);
});

it('a stop whose program its bound ended, no request behind it: nothing is left unhandled', async () => {
  const unhandled: unknown[] = [];
  const note = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', note);
  try {
    await hear({ data: { type: 'fs', request: { id: 3, op: 'stop', within: 1000 } } });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  } finally {
    process.off('unhandledRejection', note);
  }
});

// The stop above was its first; this one is a disposal's over a restart: the first death is told all the same.
it('a program its bound ended (ADR-0697), stopped again: what it wrote lands, then the answer is that error', async () => {
  await hear({ data: { type: 'fs', request: { id: 2, op: 'stop', within: 1000 } } });
  done.length = 0;
  const answered = flush(true);
  await new Promise((resolve) => setImmediate(resolve));
  expect(done).toEqual([]);
  landed();
  await answered;
  expect(store.pending).toBe(false);
  expect(done).toEqual([
    'freed',
    'last answer',
    'the program was ended with fs calls in flight',
    'closed',
  ]);
});
