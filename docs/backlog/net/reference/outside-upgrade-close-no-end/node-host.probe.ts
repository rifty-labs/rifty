// Node host, Node v24.16.0 against rifty in the parity runner: copy to
// tools/node-parity-runner/cases/http/zz-probe.test.ts, then from the repo root `PROBE_OUT=<file> npx vitest run <that file>`.
// `PROBE_N` runs per program (default 5), outputs tallied; `PROBE_ONLY=<names>` (comma-separated, e.g.
// `ws end,ws destroy`) runs those alone.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';

const REF = resolve(
  __dirname,
  '../../../../docs/backlog/net/reference/outside-upgrade-close-no-end',
);
const OUT = process.env.PROBE_OUT!;
const N = Number(process.env.PROBE_N ?? 5);
const wsDir = dirname(createRequire(import.meta.url).resolve('ws/package.json'));
const wsFiles: Record<string, string> = {};
for (const f of [
  'package.json',
  'index.js',
  ...readdirSync(join(wsDir, 'lib')).map((f) => `lib/${f}`),
])
  wsFiles[`node_modules/ws/${f}`] = readFileSync(join(wsDir, f), 'utf8');
let server: ReturnType<typeof spawn>;
let url = '';
beforeAll(async () => {
  const host = Object.values(networkInterfaces())
    .flat()
    .find((i) => i?.family === 'IPv4' && !i.internal)!.address;
  server = spawn(process.execPath, [join(REF, 'server.cjs'), host]);
  url = await new Promise<string>((r) => server.stdout!.once('data', (d) => r(String(d).trim())));
});
afterAll(() => {
  server.kill();
});
it('ref', async () => {
  appendFileSync(OUT, `node ${process.version} url ${url}\n`);
  const client = readFileSync(join(REF, 'client.cjs'), 'utf8');
  const ws = readFileSync(join(REF, 'ws-client.cjs'), 'utf8');
  const programs: Record<string, string> = {
    'client end': client.replace('process.argv[2]', JSON.stringify(url)),
    'client destroy': client.replace(
      'process.argv[2]',
      JSON.stringify(url.replace(/end$/, 'destroy')),
    ),
    'client late': client.replace('process.argv[2]', JSON.stringify(url.replace(/end$/, 'late'))),
    'ws end': ws.replace('process.argv[2]', JSON.stringify(url.replace('http:', 'ws:'))),
    'ws destroy': ws.replace(
      'process.argv[2]',
      JSON.stringify(url.replace('http:', 'ws:').replace(/end$/, 'destroy')),
    ),
  };
  for (const [name, code] of Object.entries(programs).filter(([n]) =>
    (process.env.PROBE_ONLY ?? n).split(',').includes(n),
  )) {
    const p = {
      kind: 'http' as const,
      patchesSharedRealm: true as const,
      drainCapMs: 5_000,
      code,
      setup: { files: wsFiles },
    };
    for (const runner of ['node', 'rifty']) {
      const tally = new Map<string, number>();
      for (let i = 0; i < N; i++) {
        let out: string;
        const t = Date.now();
        try {
          out = runner === 'node' ? await runInNode(p) : await runInRifty(p);
        } catch (e) {
          out = `THREW ${(e as Error).message.split('\n')[0].slice(0, 100)}`;
        }
        appendFileSync(OUT, `  ${name} ${runner} ms=${Date.now() - t}\n`);
        tally.set(out, (tally.get(out) ?? 0) + 1);
      }
      for (const [o, n] of tally)
        appendFileSync(OUT, `${name}\t${runner}\t${n}/${N}\t${JSON.stringify(o)}\n`);
    }
  }
}, 600_000);
