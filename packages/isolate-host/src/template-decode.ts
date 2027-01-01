/**
 * An artifact's decode (ADR-0572 §1): the layer's pack, its identity and budget. Runs on the
 * template's decode thread (`template-worker.ts`), not the consumer's event loop.
 */
import { createHash } from 'node:crypto';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import type { Codec, MemoryFs, PackEntry } from './codec-loader.ts';

/** What a decode gives the registry: the artifact's `templateId`, `snapshotId`, pack and budget. */
export interface Decoded {
  readonly id: string;
  readonly version: string;
  readonly pack: Uint8Array;
  readonly budget: number;
}

/**
 * The key the decode thread's answer is posted under (`{ [ANSWER]: answer }`): whatever else its
 * parent gets from the thread (a preload's message, `--watch`'s `watch:import`) is not it.
 */
export const ANSWER = 'isolate-host:template-decode';
/** The decode thread's answer: the decode, or its refusal as thrown there. */
export type Answer = Decoded | { readonly error: Error; readonly code?: unknown };

const MOUNT = '/node_modules';
const PAYLOAD = 'payload/node_modules';

export const coded = <E extends Error>(error: E, code: string): E & { code: string } =>
  Object.assign(error, { code });

function artifactError(reason: string): Error {
  return coded(
    new Error(`isolate-host template: not a usable produceDependencySnapshot artifact (${reason})`),
    'ERR_ISOLATE_HOST_TEMPLATE_ARTIFACT',
  );
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** gzip by its magic, otherwise br (the producer's two encodings). */
function untar(artifact: Uint8Array): Uint8Array {
  if (artifact[0] === 0x1f && artifact[1] === 0x8b) {
    try {
      return gunzipSync(artifact);
    } catch (error) {
      throw artifactError(`gzip: ${reason(error)}`);
    }
  }
  try {
    return brotliDecompressSync(artifact);
  } catch (error) {
    throw artifactError(`neither gzip nor br: ${reason(error)}`);
  }
}

export function decodeArtifact(c: Codec, artifact: Uint8Array): Decoded {
  const tar = untar(artifact);
  let entries: ReturnType<Codec['readDepSnapshotTar']>;
  let templateId: unknown;
  try {
    entries = c.readDepSnapshotTar(tar);
    templateId = c.readDepSnapshotManifest(entries).templateId;
  } catch (error) {
    throw artifactError(reason(error));
  }
  if (typeof templateId !== 'string' || templateId.length === 0)
    throw artifactError('the manifest names no templateId');
  const version = `sha256:${createHash('sha256').update(tar).digest('hex')}`;
  const fs = new c.MemoryFsSync();
  for (const dir of c.GUEST_DIRS) fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(MOUNT, { recursive: true });
  const mounted = entries.filter((e) => e.path === PAYLOAD || e.path.startsWith(`${PAYLOAD}/`));
  const target = (path: string): string => MOUNT + path.slice(PAYLOAD.length);
  try {
    for (const e of mounted) {
      const path = target(e.path);
      if (e.directory) fs.mkdirSync(path, { recursive: true });
      else {
        fs.mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        if (e.link === undefined) fs.writeFileSync(path, e.bytes);
        else fs.symlinkSync(e.link, path);
      }
    }
    // The tar's modes and times (the producer writes 0), set once every child exists.
    for (const e of mounted) {
      const t = e.mtimeMs;
      if (e.link === undefined) fs.chmodSync(target(e.path), e.mode);
      fs.restoreStatSync(target(e.path), { mtimeMs: t, atimeMs: t, ctimeMs: t, birthtimeMs: t });
    }
    // The codec's walk refuses what a state cannot hold (a name, a time) by name.
    const budget = c.snapshotBudget(fs);
    const pack = c.packTemplate(packEntries(c, fs));
    return { id: templateId, version, pack, budget };
  } catch (error) {
    // A name or time the snapshot format cannot hold.
    throw artifactError(reason(error));
  }
}

/**
 * Every entry of `fs`, a directory before its children, with its times and mode (the pack's input),
 * a file with the loader's analysis of it (ADR-0572 Corrections 2026-12-21: computed here once, not
 * in each run).
 */
function packEntries(c: Codec, fs: MemoryFs): PackEntry[] {
  const out: PackEntry[] = [];
  fs.describe((node) => {
    const { path, times } = node;
    if (node.kind === 'link') out.push({ path, dir: false, link: node.target, times });
    else if (node.kind === 'dir') out.push({ path, dir: true, mode: node.mode, times });
    else {
      const analysis = c.analyzeModule(path, node.bytes);
      const file = { path, dir: false, bytes: node.bytes, mode: node.mode, times };
      out.push(analysis === undefined ? file : { ...file, analysis });
    }
  });
  return out;
}
