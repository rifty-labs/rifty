/**
 * The project's dependency snapshot, made as an embedder's CI makes it: `produceDependencySnapshot`
 * from the published `@riftydev/workbench` (its `dist/`, bundled for Node), the bench's registry.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { publishedPackages } from './no-coi-build-bundle.mjs';

export const TEMPLATE_ID = 'no-coi-build';
/** Installed tree as is, no replay archives (packages/rifty/README.md). */
export const PROFILE = 'frozen';
/** The producer's smaller encoding, served as packages/workbench/README.md says. */
export const ENCODING = 'br';

async function loadProducer(root) {
  const result = await build({
    absWorkingDir: root,
    stdin: {
      contents: "export { produceDependencySnapshot } from '@riftydev/workbench';",
      resolveDir: root,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    write: false,
    logLevel: 'error',
    plugins: [publishedPackages(root)],
    // CommonJS dependencies inside an ES module bundle.
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  const dir = mkdtempSync(join(tmpdir(), 'rifty-no-coi-build-producer-'));
  try {
    const file = join(dir, 'producer.mjs');
    writeFileSync(file, result.outputFiles[0].contents);
    return (await import(pathToFileURL(file).href)).produceDependencySnapshot;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** `{ archive, encoding, snapshotId, templateId, profile }` of `project` (a dir with npm's lockfile). */
export async function produceSnapshot({ root, project, registryUrl }) {
  const produce = await loadProducer(root);
  const produced = await produce({
    packageJsonText: readFileSync(resolve(project, 'package.json'), 'utf8'),
    packageLockText: readFileSync(resolve(project, 'package-lock.json'), 'utf8'),
    registryUrl,
    templateId: TEMPLATE_ID,
    profile: PROFILE,
    encoding: ENCODING,
  });
  return {
    archive: Buffer.from(produced.archive),
    encoding: produced.contentEncoding,
    snapshotId: produced.snapshotId,
    templateId: TEMPLATE_ID,
    profile: PROFILE,
  };
}
