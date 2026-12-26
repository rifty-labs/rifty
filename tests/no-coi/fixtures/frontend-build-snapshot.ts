import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { triggerPackument } from '../../../packages/npm-client/src/_test-fixtures/trigger-packument.mjs';
import { extractTarGz } from '../../../packages/npm-client/src/unpacker.ts';
import { produceDependencySnapshot } from '../../../packages/workbench/src/glue/dep-snapshot-producer.ts';
import { lockText, manifestText, tree } from './frontend-build-project.ts';

const REGISTRY = 'https://registry.test';
type Manifest = { name: string; version: string; dist?: Record<string, unknown> };

/**
 * The scenario's dependency snapshot: rifty's producer, profile frozen, over the vendored lock. The
 * registry is the vendored archives, SRI-checked: packuments from each archive's own manifest;
 * esbuild-wasm 0.28.0 (the no-COI recipe's) with its original registry answer. Packages rifty never
 * downloads answer as the real registry does, metadata only: the twin's `@napi-rs/lzma-linux-x64-gnu`
 * and the platform packages of the esbuild picked again (`rollup-companions/provenance.json`
 * `metadata`). Anything else answers 404, as an absent package.
 */
export async function bake(out: string) {
  const tarballs = new Map<string, Buffer>();
  const packuments = new Map<string, { versions: Record<string, unknown> }>();
  const serve = (manifest: Manifest, body: Buffer, url: string, integrity: string) => {
    if (`sha512-${createHash('sha512').update(body).digest('base64')}` !== integrity)
      throw new Error(`${manifest.name}@${manifest.version}: integrity`);
    const path = new URL(url).pathname;
    tarballs.set(path, body);
    const doc = packuments.get(manifest.name) ?? { versions: {} };
    doc.versions[manifest.version] = {
      ...manifest,
      dist: { ...manifest.dist, tarball: REGISTRY + path, integrity },
    };
    packuments.set(manifest.name, doc);
  };
  const provenance: Record<string, { archive: string; integrity: string; url: string }> =
    JSON.parse(await readFile(new URL('provenance.json', tree), 'utf8'));
  for (const item of Object.values(provenance)) {
    const body = await readFile(new URL(item.archive, tree));
    const files = await extractTarGz(body);
    serve(
      JSON.parse(new TextDecoder().decode(files['package.json'])),
      body,
      item.url,
      item.integrity,
    );
  }
  const wasm = new URL('../rollup-companions/packages/esbuild-wasm-0.28.0', tree);
  const manifest = JSON.parse(await readFile(`${fileURLToPath(wasm)}.json`, 'utf8'));
  serve(
    manifest,
    await readFile(`${fileURLToPath(wasm)}.tgz`),
    manifest.dist.tarball,
    manifest.dist.integrity,
  );
  const companions = new URL('../rollup-companions/', tree);
  const { metadata } = JSON.parse(
    await readFile(new URL('provenance.json', companions), 'utf8'),
  ) as { metadata: { file: string; integrity: string }[] };
  for (const item of metadata) {
    const answer = JSON.parse(
      await readFile(new URL(`packages/${item.file}.json`, companions), 'utf8'),
    ) as Manifest & { dist: { integrity: string } };
    if (answer.dist.integrity !== item.integrity)
      throw new Error(`${answer.name}@${answer.version}: integrity`);
    const doc = packuments.get(answer.name) ?? { versions: {} };
    doc.versions[answer.version] = answer;
    packuments.set(answer.name, doc);
  }
  // npm picks esbuild from its own packument; the recipe stands in for 0.28.0 alone.
  const twin = { 'dist-tags': {}, versions: { [manifest.version]: manifest } };
  Object.assign(packuments.get('esbuild')!.versions, triggerPackument('esbuild', twin).versions);

  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = decodeURIComponent(url.slice(REGISTRY.length));
    const tarball = tarballs.get(path);
    if (tarball) return new Response(tarball.slice());
    const name = path.slice(1);
    const doc = packuments.get(name);
    if (doc) return Response.json({ name, 'dist-tags': {}, ...doc });
    return new Response('{"error":"Not found"}', { status: 404 });
  };
  try {
    const produced = await produceDependencySnapshot({
      templateId: 'frontend-build',
      packageJsonText: manifestText,
      packageLockText: lockText,
      registryUrl: REGISTRY,
      profile: 'frozen',
    });
    await writeFile(out, produced.archive);
    return { snapshotId: produced.snapshotId };
  } finally {
    globalThis.fetch = priorFetch;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await bake(process.argv[2] ?? 'snapshot.tar.gz')));
