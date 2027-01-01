/**
 * The agent of `e2e/fixtures/dd-trace.ts` (what `node sent.cjs` prints, in both dd-trace specs) in real Node,
 * fed uploads shaped as dd-trace 6.32.0's `PUT /v0.4/traces` on Node 24.16.0: a msgpack array of chunks,
 * each an array of spans; the 128-bit trace id is `meta['_dd.p.tid']` of a chunk's first span (upper half,
 * hex) and every span's `trace_id` (uint64, lower half). Its line says "1" only for one full id of both
 * spans, and names an upload it cannot decode or a chunk without the upper half. One flush sends both
 * chunks in one upload, two flushes in two.
 */
import { fork } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Packr } from 'msgpackr';
import { expect, it } from 'vitest';
import { DD_TRACE_FILES, DD_TRACE_RUNS } from '../e2e/fixtures/dd-trace.ts';

const packr = new Packr({ useRecords: false, int64AsType: 'bigint' });
// Above 2^63: msgpackr writes it as a uint64 (0xcf), as dd-trace writes every id.
const LOW = 0xd8eed459d1c41f55n;
const TID = '6b37067900000000';
const span = (name: string, id: bigint, parent: bigint, meta: Record<string, string>) => ({
  type: name === 'web.request' ? 'web' : 'http',
  trace_id: LOW,
  span_id: id,
  parent_id: parent,
  name,
  resource: 'GET',
  service: 'e2e-dd-trace',
  error: 0,
  start: 1n << 60n,
  duration: 845459,
  meta: {
    component: 'http',
    'http.method': 'GET',
    'http.url': 'http://localhost:4000/hello',
    ...meta,
  },
  metrics: { _sampling_priority_v1: 1 },
});
type Span = ReturnType<typeof span>;
// The server's chunk, then the client's with its `tcp.connect` child: the child carries no `_dd.p.tid`.
const chunks = (server: Record<string, string>, client: Record<string, string>) => [
  [span('web.request', 2n, LOW, { ...server, 'span.kind': 'server' })],
  [
    span('http.request', LOW, 0n, { ...client, 'span.kind': 'client' }),
    { ...span('tcp.connect', 3n, LOW, {}), meta: { component: 'net' } },
  ],
];
const tid = (value: string) => ({ '_dd.p.tid': value });
const ONE = chunks(tid(TID), tid(TID));

const told = async (bodies: readonly Uint8Array[]) => {
  const cwd = await mkdtemp(join(tmpdir(), 'rifty-dd-agent-'));
  try {
    for (const [file, text] of Object.entries(DD_TRACE_FILES))
      await writeFile(join(cwd, file), text);
    const agent = fork('./agent.cjs', { cwd });
    try {
      const port = await new Promise<number>((resolve) => agent.once('message', resolve));
      const line = new Promise<string>((resolve) => agent.once('message', resolve));
      for (const body of bodies)
        await new Promise<void>((resolve, reject) => {
          const headers = { 'datadog-meta-lang': 'nodejs', 'content-type': 'application/msgpack' };
          request({ port, method: 'PUT', path: '/v0.4/traces', headers }, (res) =>
            res.resume().on('end', resolve),
          )
            .on('error', reject)
            .end(body);
        });
      return await line;
    } finally {
      agent.kill();
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};

const expected = DD_TRACE_RUNS.find(([line]) => line === 'node sent.cjs')?.[1].split('\n')[1];

const SPLIT = chunks(tid(TID), tid(TID.replace('7', '8')));
const bothWays = (trace: typeof ONE) => [
  { put: 'one upload', bodies: [trace] },
  { put: 'two uploads', bodies: trace.map((chunk) => [chunk]) },
];

it.each(bothWays(ONE))('one full trace id, $put: the line the specs expect', async ({ bodies }) => {
  expect(await told(bodies.map((body) => packr.pack(body)))).toBe(expected);
});

it.each(bothWays(SPLIT))(
  'the same lower half, another upper, $put: two traces',
  async ({ bodies }) => {
    expect(await told(bodies.map((body) => packr.pack(body)))).toBe(
      'PUT /v0.4/traces nodejs GET /hello web.request http.request 2',
    );
  },
);

it('the same upper half, another lower, of a child span alone: two traces', async () => {
  const [server, [client, child]] = ONE as [Span[], [Span, Span]];
  const trace = [server, [client, { ...child, trace_id: LOW ^ 1n }]];
  expect(await told([packr.pack(trace)])).toBe(
    'PUT /v0.4/traces nodejs GET /hello web.request http.request 2',
  );
});

it.each([
  ['lost in both chunks', {}, {}],
  ['lost in one chunk', tid(TID), {}],
  ['not hex', tid('z'.repeat(16)), tid('z'.repeat(16))],
  ['cut to 8 digits', tid(TID.slice(0, 8)), tid(TID.slice(0, 8))],
])('the upper half %s: named, not counted', async (_, server, client) => {
  expect(await told([packr.pack(chunks(server, client))])).toMatch(
    /^PUT \/v0\.4\/traces undecodable: _dd\.p\.tid /u,
  );
});

it('an upload cut by its last byte: named, not counted', async () => {
  expect(await told([packr.pack(ONE).subarray(0, -1)])).toMatch(
    /^PUT \/v0\.4\/traces undecodable: /u,
  );
});
