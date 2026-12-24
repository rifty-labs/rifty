/**
 * Under `preload.mjs`: the artifacts given (files) registered all at once, each on its decode
 * thread, then each decoded synchronously on this thread; prints per artifact whether the two agree
 * (identity, budget, the pack byte for byte). Run by plain `node` (type stripping).
 */
import { readFileSync } from 'node:fs';
import { loadCodec } from '../../../src/codec-loader.ts';
import { decodeArtifact } from '../../../src/template-decode.ts';
import { registerTemplate, registeredTemplate } from '../../../src/template.ts';

const artifacts = process.argv.slice(2).map((file) => readFileSync(file));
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
