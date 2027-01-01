/**
 * A template's decode thread (`dist/template-worker.js`, built by `scripts/build-runtime.mjs`):
 * one per decode, given the artifact's bytes; posts the {@link Decoded} (its pack transferred) or
 * the refusal, under {@link ANSWER}, then ends.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { loadCodec } from './codec-loader.ts';
import { ANSWER, type Answer, decodeArtifact } from './template-decode.ts';

const port = parentPort;
if (port === null) throw new Error('isolate-host template: the decode thread runs as a Worker');
const c = await loadCodec();
const answer = (a: Answer, transfer: ArrayBuffer[] = []) =>
  port.postMessage({ [ANSWER]: a }, transfer);
let decoded: ReturnType<typeof decodeArtifact> | undefined;
try {
  decoded = decodeArtifact(c, workerData as Uint8Array);
} catch (error) {
  answer({ error: error as Error, code: (error as { code?: unknown }).code });
}
if (decoded !== undefined) answer(decoded, [decoded.pack.buffer as ArrayBuffer]);
