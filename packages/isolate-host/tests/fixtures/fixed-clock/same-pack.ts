/**
 * Under `clock.mjs`, on this thread and the decode threads: the artifacts given (files) registered
 * all at once by the package at argv 2, each on its decode thread, then each decoded synchronously
 * on this thread; prints per artifact whether the two agree (identity, budget, the pack byte for
 * byte). Run by plain `node` (type stripping).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, ...files] = process.argv.slice(2) as [string, ...string[]];
const src = (file: string): string => pathToFileURL(join(root, 'src', file)).href;
const { loadCodec }: typeof import('../../../src/codec-loader.ts') = await import(
  src('codec-loader.ts')
);
const { decodeArtifact }: typeof import('../../../src/template-decode.ts') = await import(
  src('template-decode.ts')
);
const { registerTemplate, registeredTemplate }: typeof import('../../../src/template.ts') =
  await import(src('template.ts'));

const artifacts = files.map((file) => readFileSync(file));
const c = await loadCodec();
const identities = await Promise.all(artifacts.map((a) => registerTemplate(a)));
const rows = artifacts.map((a, i) => {
  const identity = identities[i] as { id: string; version: string };
  const own = decodeArtifact(c, a);
  const { pack, budget } = registeredTemplate(identity);
  return {
    identity: identity.id === own.id && identity.version === own.version,
    budget: budget === own.budget,
    bytes: pack.byteLength,
    pack: Buffer.from(pack.buffer, pack.byteOffset, pack.byteLength).equals(
      Buffer.from(own.pack.buffer, own.pack.byteOffset, own.pack.byteLength),
    ),
  };
});
console.log(JSON.stringify(rows));
