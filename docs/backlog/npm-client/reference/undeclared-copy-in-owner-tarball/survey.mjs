// node survey.mjs <empty work dir> name@version...: packages inside the tarball that its package.json needs but does not name as bundled.
import { execFile } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
const sh = promisify(execFile);
const [work, ...specs] = process.argv.slice(2);
const sum = { nested: 0, unnamed: 0, needed: 0, outside: 0, parent: 0 };
const one = async (spec, i) => {
  const at = spec.lastIndexOf('@');
  const name = spec.slice(0, at);
  const version = spec.slice(at + 1);
  const dir = join(work, String(i));
  mkdirSync(dir);
  const m = await (
    await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}/${version}`)
  ).json();
  const tgz = join(dir, 'p.tgz');
  await pipeline(Readable.fromWeb((await fetch(m.dist.tarball)).body), createWriteStream(tgz));
  const out = join(dir, 'x');
  mkdirSync(out);
  await sh('tar', [
    'xzf',
    tgz,
    '-C',
    out,
    '--strip-components=1',
    '--no-same-owner',
    '--wildcards',
    '*/package.json',
  ]);
  const RE = /^(?:node_modules\/(?:@[^/]+\/)?[^/.@][^/]*\/)+package\.json$/;
  const read = (p) => {
    try {
      return JSON.parse(readFileSync(join(out, p), 'utf8'));
    } catch {
      return null;
    }
  };
  const root = read('package.json');
  const paths = readdirSync(out, { recursive: true })
    .filter((p) => RE.test(p))
    .map((p) => p.slice(0, -'/package.json'.length));
  const have = new Map(paths.map((p) => [p, read(`${p}/package.json`)]));
  const b = root.bundleDependencies ?? root.bundledDependencies ?? [];
  const named = new Set(b === true ? Object.keys(root.dependencies ?? {}) : b);
  const needs = (q) => ({ ...q?.dependencies, ...q?.optionalDependencies });
  const resolve = (from, dep) => {
    for (let d = from; ; ) {
      const p = `${d ? `${d}/` : ''}node_modules/${dep}`;
      if (have.has(p)) return p;
      if (!d) return;
      const k = d.lastIndexOf('node_modules/');
      d = d.slice(0, Math.max(0, k - 1));
    }
  };
  const closure = new Set();
  const todo = [...named].map((n) => `node_modules/${n}`).filter((p) => have.has(p));
  while (todo.length) {
    const p = todo.pop();
    if (closure.has(p)) continue;
    closure.add(p);
    for (const d of Object.keys({ ...needs(have.get(p)), ...have.get(p)?.peerDependencies })) {
      const q = resolve(p, d);
      if (q) todo.push(q);
    }
  }
  const top = paths.filter((p) => p.lastIndexOf('node_modules/') === 0).map((p) => p.slice(13));
  const unnamed = top.filter((n) => !named.has(n));
  const needed = unnamed.filter((n) => n in needs(root));
  const outside = needed.filter((n) => !closure.has(`node_modules/${n}`));
  const parent = paths.filter((p) => {
    const k = p.lastIndexOf('/node_modules/');
    if (k < 0) return false;
    const q = have.get(p.slice(0, k));
    const n = p.slice(k + 14);
    return n in needs(q) && !(q.bundleDependencies ?? q.bundledDependencies ?? []).includes?.(n);
  });
  for (const [k, v] of Object.entries({
    nested: paths.length,
    unnamed: unnamed.length,
    needed: needed.length,
    outside: outside.length,
    parent: parent.length,
  }))
    sum[k] += v;
  return `${spec} | in the tarball ${paths.length}, of them directly below it ${top.length} | named ${named.size} | not named ${unnamed.length} | not named, needed by the package itself ${needed.length} ${needed.slice(0, 8).join(',')} | of those no named one leads to it (no inBundle) ${outside.length} ${outside.join(',')} | deeper, needed by its parent, which does not name it ${parent.length} | nothing leads to it at all ${paths.filter((p) => !closure.has(p)).length - outside.length}`;
};
const lines = [];
const q = specs.entries();
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (const [i, s] of q)
      lines[i] = await one(s, i).catch((e) => `${s} | FAILED ${e.message.slice(0, 200)}`);
  }),
);
console.log(lines.join('\n'));
console.log('sum', JSON.stringify(sum));
