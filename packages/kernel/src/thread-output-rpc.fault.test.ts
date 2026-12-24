import { afterEach, beforeEach, expect, it } from 'vitest';
import { type SyncRpcCallerContext, SyncRpcHandlers } from './ipc/sync-handlers.ts';
import { encodeBinaryRequest } from './ipc/sync-rpc.ts';
import type { ProcessRecord } from './process-record.ts';
import type { KernelProcessOutput } from './shared-globals.ts';
import { outputBehind, processOutput, registerThreadOutput } from './thread-output-rpc.ts';
import {
  type WorkerStdioOutputReceiver,
  admitThreadWrite,
  bindWorkerStdioOutput,
  bindWorkerStdioOutputReceiver,
  createWorkerOutputState,
  cutWorkerOutput,
  sealWorkerOutput,
} from './worker-stdio-drain.ts';

// The process's own output, its receiver, the request table: real. No thread: its side is called
// here, and its request's reply is a promise.
let shown: string[];
let receiver: WorkerStdioOutputReceiver;
let state: ReturnType<typeof createWorkerOutputState>;
let channels: MessageChannel[];
let rpc: SyncRpcHandlers;
let main: (text: string) => void;
/** Behind everything the ports already hold. */
const portsDelivered = async () => {
  const { port1, port2 } = new MessageChannel();
  await new Promise((resolve) => {
    port1.onmessage = resolve;
    port2.postMessage(null);
  });
  port1.close();
};

beforeEach(() => {
  shown = [];
  state = createWorkerOutputState();
  rpc = new SyncRpcHandlers();
  const [stdout, stderr, control] = [
    new MessageChannel(),
    new MessageChannel(),
    new MessageChannel(),
  ];
  channels = [stdout, stderr, control];
  receiver = bindWorkerStdioOutputReceiver({ stdout: stdout.port1, stderr: stderr.port1 }, state, {
    onChunk: (stream, bytes) => shown.push(`${stream} ${new TextDecoder().decode(bytes)}`),
    onDrained: () => shown.push('drained'),
    onProtocolError(error) {
      throw error;
    },
  });
  control.port1.onmessage = (event) => receiver.acceptOrderFrame(event.data);
  const writer = bindWorkerStdioOutput(stdout.port2, state, 'stdout', control.port2);
  main = (text) => writer.write(new TextEncoder().encode(text));
});
afterEach(() => {
  for (const { port1, port2 } of channels) {
    port1.close();
    port2.close();
  }
});

function thread(context: SyncRpcCallerContext = {}): {
  fds: KernelProcessOutput;
  replies: Promise<unknown>[];
  sizes: number[];
} {
  registerThreadOutput(rpc, context, {
    writeOutput: outputBehind(receiver, (stream, bytes) => {
      shown.push(`${stream} ${bytes.length > 99 ? bytes.length : new TextDecoder().decode(bytes)}`);
    }),
  } as unknown as ProcessRecord);
  const replies: Promise<unknown>[] = [];
  const sizes: number[] = [];
  const fds = processOutput({
    call: () => {
      throw new Error('binary only');
    },
    callBinary(method, payload) {
      sizes.push(encodeBinaryRequest(method, payload).length);
      replies.push(Promise.resolve(rpc.dispatch({ binary: true, method, payload }, context)));
    },
  });
  return { fds, replies, sizes };
}
const bytes = (text: string) => new TextEncoder().encode(text);

it("two threads' writes stand behind everything the process had written, in their order", async () => {
  const [a, b] = [thread(), thread()];
  main('1');
  main('2');
  a.fds.stdout.write(bytes('a'));
  main('3');
  b.fds.stderr.write(bytes('b'));
  expect(shown).toEqual([]);
  await Promise.all([...a.replies, ...b.replies]);
  expect(shown).toEqual(['stdout 1', 'stdout 2', 'stdout a', 'stdout 3', 'stderr b']);
  a.fds.stdout.write(bytes('at once'));
  expect(shown.at(-1)).toBe('stdout at once');
});

it('a write that waits when the process output ends is shown before the end; a later one gets no reply', async () => {
  const { fds, replies } = thread();
  main('1');
  fds.stdout.write(bytes('a'));
  sealWorkerOutput(state);
  receiver.cut(await cutWorkerOutput(state));
  await replies[0];
  expect(shown).toEqual(['stdout 1', 'stdout a', 'drained']);
  fds.stdout.write(bytes('late'));
  let replied = false;
  void replies[1]?.then(() => {
    replied = true;
  });
  await portsDelivered();
  expect(replies).toHaveLength(2);
  expect(replied).toBe(false);
  expect(shown).toHaveLength(3);
});

it("a write that waits when its thread is terminated is not shown behind the creator's next line", async () => {
  const lifetime = new AbortController();
  const { fds } = thread({ detached: lifetime.signal });
  main('terminated');
  fds.stdout.write(bytes('a'));
  lifetime.abort();
  await portsDelivered();
  expect(shown).toEqual(['stdout terminated']);
});

it('a write that comes by another channel stands where it was made, however late it comes', async () => {
  main('1');
  const behind = admitThreadWrite(state);
  main('2');
  await portsDelivered();
  receiver.acceptThreadWrite(behind, () => shown.push('thread'));
  expect(shown).toEqual(['stdout 1', 'thread', 'stdout 2']);
});

it('the output has not ended while such a write is on its way; none is taken after the end', async () => {
  const behind = admitThreadWrite(state);
  sealWorkerOutput(state);
  receiver.cut(await cutWorkerOutput(state));
  expect(shown).toEqual([]);
  receiver.acceptThreadWrite(behind, () => shown.push('thread'));
  expect(shown).toEqual(['thread', 'drained']);
  expect(() => admitThreadWrite(state)).toThrow('closed');
});

it('a write larger than a request goes in parts that fit the ring; a caller that is no thread is refused', () => {
  const { fds, sizes } = thread();
  fds.stdout.write(new Uint8Array(600 * 1024));
  expect(shown).toEqual(['stdout 262144', 'stdout 262144', 'stdout 90112']);
  expect(Math.max(...sizes)).toBeLessThan(1024 * 1024);
  const payload = Uint8Array.of(1, 65);
  expect(() =>
    rpc.dispatch({ binary: true, method: 'kernel.process-output', payload }, {}),
  ).toThrow('closed caller');
});
