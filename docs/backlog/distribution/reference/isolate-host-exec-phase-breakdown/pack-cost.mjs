#!/usr/bin/env node
// The template build's analysis (ADR-0572 Corrections 2026-12-21), apart from the rest: the pack
// with and without each file's analysis (bytes, per library and total) and the analysis's time on
// this thread, over a built package's `dist/codec.js`.
//   node pack-cost.mjs --pkg packages/isolate-host --artifact template.tar.gz [--n 5]
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
};
const pkg = resolve(arg('--pkg', 'packages/isolate-host'));
const n = Number(arg('--n', 5));
const c = await import(pathToFileURL(join(pkg, 'dist/codec.js')).href);
const tar = gunzipSync(readFileSync(arg('--artifact')));
const PAYLOAD = 'payload/node_modules';
const files = c
  .readDepSnapshotTar(tar)
  .filter((e) => e.path.startsWith(`${PAYLOAD}/`) && !e.directory && e.link === undefined)
  .map((e) => ({ path: `/node_modules${e.path.slice(PAYLOAD.length)}`, bytes: e.bytes }));
const libraryOf = (path) => {
  const [, , a, b] = path.split('/');
  return a.startsWith('@') ? `${a}/${b}` : a;
};
const now = () => performance.now();
const times = [];
let analyses;
for (let i = 0; i < n; i++) {
  const t0 = now();
  analyses = files.map((f) => c.analyzeModule(f.path, f.bytes));
  times.push(now() - t0);
}
times.sort((a, b) => a - b);
const times4 = { mtimeMs: 0, atimeMs: 0, ctimeMs: 0, birthtimeMs: 0 };
const dirs = new Set(['/']);
for (const { path } of files)
  for (let at = path.indexOf('/', 1); at !== -1; at = path.indexOf('/', at + 1))
    dirs.add(path.slice(0, at));
const entries = (withAnalysis) => [
  ...[...dirs].sort().map((path) => ({ path, dir: true, times: times4 })),
  ...files.map((f, i) => ({
    path: f.path,
    dir: false,
    bytes: f.bytes,
    times: times4,
    ...(withAnalysis && analyses[i] !== undefined && { analysis: analyses[i] }),
  })),
];
// Parents before children: directories sorted, then the files.
const byLibrary = {};
const packOf = (list) => c.packTemplate(list).byteLength;
const total = { without: packOf(entries(false)), with: packOf(entries(true)) };
for (const [i, f] of files.entries()) {
  if (analyses[i] === undefined) continue;
  const lib = libraryOf(f.path);
  const one = (a) =>
    c.packTemplate([
      {
        path: '/f.js',
        dir: false,
        bytes: new Uint8Array(0),
        times: times4,
        ...(a && { analysis: a }),
      },
    ]).byteLength;
  byLibrary[lib] = (byLibrary[lib] ?? 0) + one(analyses[i]) - one(undefined);
}
console.log(
  JSON.stringify(
    {
      files: files.length,
      analysed: analyses.filter((a) => a !== undefined).length,
      analysisMs: { median: times[Math.floor(n / 2)], min: times[0], max: times[n - 1], n },
      packBytes: { ...total, grows: total.with - total.without },
      growsByLibrary: byLibrary,
    },
    null,
    1,
  ),
);
