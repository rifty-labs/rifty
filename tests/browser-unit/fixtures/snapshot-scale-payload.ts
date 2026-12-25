/**
 * The ms application snapshot plus inert scale bytes in its node_modules
 * (as replica-public-scale-snapshot.mts): a 48 MiB payload, three times the
 * replica's capture cap (ADR-0643), whose commit outlasts the open's next writes.
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createMemoryFs } from '../../../packages/vfs/src/internal/index.ts';
import {
  buildDepSnapshot,
  parseDepSnapshotTar,
  prepareDepSnapshotRestore,
  serializeDepSnapshotTar,
} from '../../../packages/workbench/src/glue/dep-snapshot.ts';
import { bakeApplicationPackage } from './snapshot-application-package.ts';

const BLOB = 4 * 1024 * 1024;
const BLOBS = 12;

export async function bakeScalePayloadPackage() {
  const app = await bakeApplicationPackage();
  const initial = parseDepSnapshotTar(new Uint8Array(gunzipSync(new Uint8Array(app.archive))));
  const { fsSync: fs } = createMemoryFs();
  fs.mkdirSync('/workspace', { recursive: true });
  fs.writeFileSync('/workspace/package.json', new TextEncoder().encode(initial.packageJsonText));
  (await prepareDepSnapshotRestore(fs, '/workspace', initial)).apply();
  fs.mkdirSync('/workspace/node_modules/.progress-scale');
  for (let i = 0; i < BLOBS; i++)
    fs.writeFileSync(
      `/workspace/node_modules/.progress-scale/${i}.bin`,
      new Uint8Array(BLOB).fill(i),
    );
  const tar = serializeDepSnapshotTar(
    buildDepSnapshot(fs, '/workspace', {
      templateId: initial.templateId,
      deps: { ...initial.deps },
      packages: initial.packages,
    }),
  );
  return {
    archive: [...gzipSync(tar)],
    snapshotId: `sha256:${createHash('sha256').update(tar).digest('hex')}`,
    manifestText: app.manifestText,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await bakeScalePayloadPackage()));
