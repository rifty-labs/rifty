// Recorded 2026-12-18. From repo root with Node 24.16.0:
// node tests/browser-unit/fixtures/npm-create-vite/record.ts
import { writeFileSync } from 'node:fs';
import { constants, brotliCompressSync } from 'node:zlib';
import { registryUpstream } from '../../../../tools/registry/src/registry-mode.ts';
import { archive, createViteOracle } from './scenario.ts';

const upstream = registryUpstream({});
const entries = new Map<string, Buffer>();
const oracle = await createViteOracle(async (req, res) => {
  try {
    const path = req.url!;
    const url = new URL(path, upstream);
    if (url.origin !== new URL(upstream).origin) throw Error(path);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const headers = new Headers();
    for (const name of ['accept', 'content-type', 'content-encoding'] as const) {
      const value = req.headers[name];
      if (value) headers.set(name, value);
    }
    const response = await fetch(url, {
      method: req.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
      redirect: 'error',
    });
    if (!response.ok) throw Error(`${path} ${response.status}`);
    const body = Buffer.from(await response.arrayBuffer());
    entries.set(`${req.method} ${path}`, body);
    res.setHeader('content-type', response.headers.get('content-type')!);
    res.end(body);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    res.writeHead(400).end();
  }
});
console.log(oracle.out, '\n', oracle.tree);
if (oracle.status !== 0) throw Error(`npm create exited ${oracle.status}`);
if (!process.exitCode) {
  const ordered = [...entries].sort(([a], [b]) => a.localeCompare(b, 'en'));
  console.log(ordered.map(([key, body]) => `${key} ${body.length}`).join('\n'));
  const index = Buffer.from(
    `${JSON.stringify(ordered.map(([key, bytes]) => [key, bytes.length]))}\n`,
  );
  const bytes = Buffer.concat([index, ...ordered.map(([, body]) => body)]);
  writeFileSync(
    archive,
    brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 7 } }),
  );
}
