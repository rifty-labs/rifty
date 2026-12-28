import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extractTarGz } from '../../../packages/npm-client/src/unpacker.ts';
import { produceDependencySnapshot } from '../../../packages/workbench/src/glue/dep-snapshot-producer.ts';
import { type VendoredProject, projects } from './frontend-build-project.ts';

const REGISTRY = 'https://registry.test';
type Manifest = { name: string; version: string; dist?: Record<string, unknown> };

/**
 * A project's vendored registry at `origin`: `project.registry`'s archives (`provenance.json`),
 * SRI-checked, packuments from each archive's own manifest; esbuild-wasm 0.28.0 (the no-COI recipe's)
 * with its original registry answer. Packages rifty never downloads answer as the real registry does,
 * metadata only: esbuild 0.28.0, which rifty picks again for the locks' 0.28.2, and its platform
 * packages; the twin's `@napi-rs/lzma-linux-x64-gnu`; `fsevents` (`rollup-companions/provenance.json`).
 * Anything else answers 404, as an absent package. `path`: the request's, percent-decoded.
 */
export async function vendoredRegistry(project: VendoredProject, origin: string) {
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
      dist: { ...manifest.dist, tarball: origin + path, integrity },
    };
    packuments.set(manifest.name, doc);
  };
  const tree = project.registry;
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
  const companions = new URL(
    '../../integration/fixtures/registry/rollup-companions/',
    import.meta.url,
  );
  const wasm = fileURLToPath(new URL('packages/esbuild-wasm-0.28.0', companions));
  const manifest = JSON.parse(await readFile(`${wasm}.json`, 'utf8'));
  serve(manifest, await readFile(`${wasm}.tgz`), manifest.dist.tarball, manifest.dist.integrity);
  const { packages, metadata } = JSON.parse(
    await readFile(new URL('provenance.json', companions), 'utf8'),
  ) as Record<'packages' | 'metadata', { file: string; integrity: string }[]>;
  const esbuild = packages.find(({ file }) => file === 'esbuild-0.28.0')!;
  for (const item of [esbuild, ...metadata]) {
    const answer = JSON.parse(
      await readFile(new URL(`packages/${item.file}.json`, companions), 'utf8'),
    ) as Manifest & { dist: { integrity: string } };
    if (answer.dist.integrity !== item.integrity)
      throw new Error(`${answer.name}@${answer.version}: integrity`);
    const doc = packuments.get(answer.name) ?? { versions: {} };
    doc.versions[answer.version] = answer;
    packuments.set(answer.name, doc);
  }
  return (path: string): Response => {
    const tarball = tarballs.get(path);
    if (tarball) return new Response(tarball.slice());
    const name = path.slice(1);
    const doc = packuments.get(name);
    if (doc) return Response.json({ name, 'dist-tags': {}, ...doc });
    return new Response('{"error":"Not found"}', { status: 404 });
  };
}

/**
 * A project's dependency snapshot: rifty's producer, profile frozen, over its vendored registry.
 * `produce`: the producer, from sources unless a caller hands the published one (the packed spec).
 */
export async function bake(
  out: string,
  project: VendoredProject = projects['vite7-npm'],
  produce = produceDependencySnapshot,
) {
  const answer = await vendoredRegistry(project, REGISTRY);
  const priorFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return answer(decodeURIComponent(url.slice(REGISTRY.length)));
  };
  try {
    const produced = await produce({
      templateId: 'frontend-build',
      packageJsonText: project.manifestText,
      packageLockText: project.lockText,
      registryUrl: REGISTRY,
      profile: 'frozen',
    });
    await writeFile(out, produced.archive);
    return { snapshotId: produced.snapshotId };
  } finally {
    globalThis.fetch = priorFetch;
  }
}

// `<out> [project] [producer module URL]`: a `projects` key; a module exporting `produceDependencySnapshot`.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out = 'snapshot.tar.gz', name = 'vite7-npm', producer] = process.argv.slice(2);
  const project = projects[name as keyof typeof projects];
  if (project === undefined) throw new Error(`unknown project ${name}`);
  const produce =
    producer === undefined ? undefined : (await import(producer)).produceDependencySnapshot;
  if (producer !== undefined && typeof produce !== 'function')
    throw new Error(`${producer} exports no produceDependencySnapshot`);
  console.log(JSON.stringify(await bake(out, project, produce)));
}
