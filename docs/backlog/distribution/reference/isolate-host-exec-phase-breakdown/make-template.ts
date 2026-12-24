// The four-library template artifact (pdf-lib, exceljs, docx, pptxgenjs at the versions
// packages/isolate-host/package.json pins) exactly as the isolate-host tests make it
// (`tests/template-artifact.ts`: loopback registry over the installed packages, no network).
//   node_modules/.bin/tsx <this> <out.tar.gz>     (from the repo root)
import { writeFileSync } from 'node:fs';
import {
  closeRegistry,
  libraryArtifact,
} from '../../../../../packages/isolate-host/tests/template-artifact.ts';

const artifact = await libraryArtifact('gzip', 'frozen');
writeFileSync(process.argv[2] as string, artifact.archive);
console.log(artifact.snapshotId, artifact.archive.byteLength);
await closeRegistry();
