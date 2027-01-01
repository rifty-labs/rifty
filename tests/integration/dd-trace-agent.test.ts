/**
 * The agent of `e2e/fixtures/dd-trace.ts` (what `node sent.cjs` prints, in both dd-trace specs) in real Node,
 * fed uploads shaped as dd-trace 6.32.0's `PUT /v0.4/traces` on Node 24.16.0: a msgpack array of chunks,
 * each an array of spans; the 128-bit trace id is `meta['_dd.p.tid']` of a chunk's first span (upper half,
 * hex) and every span's `trace_id` (uint64, lower half). Its line says "1" only for one full id of both
 * spans, and names an upload it cannot decode.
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
// The server's chunk, then the client's with its `tcp.connect` child: the child carries no `_dd.p.tid`.
const uploads = (server: string, client: string) => [
  packr.pack([[span('web.request', 2n, LOW, { '_dd.p.tid': server, 'span.kind': 'server' })]]),
  packr.pack([
    [
      span('http.request', LOW, 0n, { '_dd.p.tid': client, 'span.kind': 'client' }),
      { ...span('tcp.connect', 3n, LOW, {}), meta: { component: 'net' } },
    ],
  ]),
];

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

it('one full trace id of both spans: the line the specs expect', async () => {
  expect(await told(uploads(TID, TID))).toBe(expected);
});

it('the same lower half, another upper: two traces', async () => {
  expect(await told(uploads(TID, TID.replace('7', '8')))).toBe(
    'PUT /v0.4/traces nodejs GET /hello web.request http.request 2',
  );
});

it('an upload cut by its last byte: named, not counted', async () => {
  const [server, client] = uploads(TID, TID) as [Uint8Array, Uint8Array];
  expect(await told([server, client.subarray(0, -1)])).toMatch(
    /^PUT \/v0\.4\/traces undecodable: /u,
  );
});
