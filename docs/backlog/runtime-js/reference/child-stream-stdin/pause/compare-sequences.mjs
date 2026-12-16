import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { Duplex } from '../../../../../../packages/io/src/index.ts';
import { WorkerInput } from '../../../../../../packages/kernel/src/worker-stdin.ts';
import {
  installInputStream,
  makeStdinReader,
} from '../../../../../../packages/runtime-js/src/builtins/process-stdin-reader.ts';
import { installRootStreams } from '../../../../../../packages/runtime-js/src/builtins/process-streams.ts';
import { riftyProcess } from '../../../../../../packages/runtime-js/src/builtins/process.ts';
import { queueIoCompletion } from '../../../../../../packages/runtime-js/src/builtins/timers.ts';
import { activeRefs } from '../../../../../../packages/runtime-js/src/internal/event-loop-keepalive.ts';
import oracle from './sequence.cjs';

installRootStreams(riftyProcess);
assert.equal(process.version, 'v24.16.0');
const turn = () => new Promise((resolve) => queueIoCompletion(resolve));
async function run(seq, writer) {
  const { port1, port2 } = new MessageChannel();
  const pipe = new WorkerInput(() => port2.postMessage({ kind: 'stdin:ready' }));
  const proc = {
    stdin: makeStdinReader(port1, false, pipe).stdin,
    nextTick: riftyProcess.nextTick,
  };
  installInputStream(proc, Duplex);
  const p = proc.stdin;
  let ready;
  const first = new Promise((resolve) => {
    ready = resolve;
  });
  const events = oracle.program(p, seq, ready);
  pipe.write(Buffer.from('P'), assert.ifError);
  await first;
  await turn();
  if (activeRefs() && writer !== 'open') {
    if (writer === 'tail') pipe.write(Buffer.from('abc'), assert.ifError);
    pipe.end();
    // Let the real ready message through, then a turn each for data and EOF.
    await new Promise((resolve) => port1.addEventListener('message', resolve, { once: true }));
    for (let i = 0; i < 4; i++) await turn();
  }
  const r = oracle.record(events, activeRefs() ? 'held' : 'exit');
  p.destroy();
  port1.close();
  port2.close();
  pipe.close();
  await turn();
  assert.equal(activeRefs(), 0);
  return r;
}

const native = new Map();
for (const line of readFileSync(process.argv[2], 'utf8').trim().split('\n')) {
  const row = JSON.parse(line);
  native.set(row.seq + row.writer, row);
}
assert.equal(native.size, 8400);

function classify(seq, pairs) {
  for (const [node, worker] of pairs) {
    for (const result of [node, worker]) {
      assert.ok(!result.events.includes('error='), seq);
      assert.ok(result.bytes === 'P' || result.bytes === 'Pabc', seq);
    }
  }
  // Select the sequence before judging any outcomes. Verify all three writers.
  const before = seq.split(/[LI]/)[0];
  const a = /^[PR]*P$/.test(seq);
  const b =
    /^[PRN2]+[LI][PLIN2]*$/.test(seq) &&
    /[N2]/.test(before) &&
    before.lastIndexOf('P') > before.lastIndexOf('R');
  if (!a && !b) return 'ordinary';
  const signature = pairs.map(([node, worker]) =>
    [node, worker].map((x) => [x.status, x.bytes, x.end]),
  );
  const idle = ['exit', 'P', 0];
  const live = ['held', 'P', 0];
  const ended = ['exit', 'P', 1];
  if (a) {
    assert.deepEqual(
      signature,
      [
        [live, idle],
        [idle, idle],
        [ended, idle],
      ],
      seq,
    );
    return 'A';
  }
  assert.deepEqual(
    signature,
    [
      [idle, live],
      [idle, ['exit', 'Pabc', 1]],
      [idle, ended],
    ],
    seq,
  );
  return 'B';
}

const totals = { exact: 0, order: 0, A: 0, B: 0 };
const counts = { ordinary: 0, A: 0, B: 0 };
const examples = new Set(['P', 'PRP', 'P2L', '2PI', 'PNI', 'PRPL', 'PRPI', 'LX']);
console.log('sequence\twriter\tclass\tNode 24.16.0\tWorkerInput');
for (const seq of oracle.sequences()) {
  const pairs = [];
  for (const writer of oracle.writers) {
    const node = native.get(seq + writer);
    assert.ok(node, seq);
    pairs.push([node, await run(seq, writer)]);
  }
  const group = classify(seq, pairs);
  counts[group]++;
  for (const [node, worker] of pairs) {
    let kind = group;
    if (node.status === worker.status && node.end === worker.end && node.bytes === worker.bytes) {
      assert.deepEqual(node.events.split(' ').sort(), worker.events.split(' ').sort(), seq);
      kind = node.events === worker.events ? 'exact' : 'order';
    } else assert.notEqual(group, 'ordinary', JSON.stringify({ node, worker }));
    totals[kind]++;
    if (examples.has(seq))
      console.log(
        [seq, node.writer, kind, ...[node, worker].map((x) => `${x.status} ${x.events}`)].join(
          '\t',
        ),
      );
  }
}
console.error({ counts, totals });
assert.deepEqual(counts, { ordinary: 2689, A: 15, B: 96 });
assert.deepEqual(totals, { exact: 5694, order: 2388, A: 30, B: 288 });
