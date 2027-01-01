/**
 * A sandbox template (ADR-0568 Corrections 2026-11-25, ADR-0572): a `produceDependencySnapshot`
 * artifact whose `payload/node_modules` a new sandbox sees at `/node_modules`. Decoded once per
 * process, on a thread of its own (ADR-0572 Corrections 2026-12-24), into one immutable layer — a
 * pack (index + file bytes) and its index — that every sandbox over it shares and nothing writes;
 * a sandbox's state holds only what it changed.
 */
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { type TemplateIndex, loadCodec } from './codec-loader.ts';
import { ANSWER, type Answer, type Decoded, coded } from './template-decode.ts';

/** A registered template: the artifact's `templateId` and its `snapshotId` (sha256 of the tar). */
export interface TemplateIdentity {
  readonly id: string;
  readonly version: string;
}

/** What a sandbox over a template starts from. */
export interface Template {
  readonly identity: TemplateIdentity;
  /** `identity` as one string: a worker keeps the pack by it. */
  readonly key: string;
  /** The layer (ADR-0572 §1): sent once to each worker that runs a sandbox over it. */
  readonly pack: Uint8Array;
  /** The pack's index, built once; its file bytes are views into `pack`. */
  readonly index: TemplateIndex;
  /** The codec's budget of an empty sandbox over it (ADR-0567 §7): its cap is `maxFsBytes` + this − one without it. */
  readonly budget: number;
}

// `src/` in the workspace and `dist/` when packed are both one level under the package root.
const DECODER = new URL('../dist/template-worker.js', import.meta.url);

let decodes = 0;
/** Artifacts decoded in this process (a test seam for the once-per-process rule). */
export function decodeCount(): number {
  return decodes;
}

/**
 * `artifact` (its buffer handed over) decoded on a thread of its own: the event loop runs
 * meanwhile. The thread holds the process as pending I/O would, ended at its answer; a refusal comes back
 * as thrown there; the thread lost (out of heap: `ERR_WORKER_OUT_OF_MEMORY`) rejects with its error,
 * unless V8's fatal OOM there ends the whole process (ADR-0572 Corrections 2027-01-01, audit I02).
 * Settled once the thread has ended, not at its answer: a `process.exit` while a thread is still being
 * torn down can hang Node 24 (two parallel registrations, then `process.exit`).
 */
function decodeOffThread(artifact: Uint8Array): Promise<Decoded> {
  decodes++;
  return new Promise((resolve, reject) => {
    const thread = new Worker(DECODER, {
      workerData: artifact,
      transferList: [artifact.buffer as ArrayBuffer],
      // None of the process's Node options, V8's alone apply: a worker refuses some (`--input-type`),
      // and a `NODE_OPTIONS` preload's pending work (a `dns.lookup`) would hold the thread's end.
      execArgv: [],
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    // The first outcome to arrive stands: a thread failing after its answer does not undo it.
    let settle: (() => void) | undefined;
    thread.on('message', (message: unknown) => {
      // Its one answer, by its key; anything else posted (`--watch`'s) is not.
      const m = (message as { [ANSWER]?: Answer } | null)?.[ANSWER];
      if (m === undefined) return;
      settle ??= !('error' in m)
        ? () => resolve(m)
        : () => reject(m.code === undefined ? m.error : coded(m.error, String(m.code)));
      // Whatever else holds the thread does not hold the process.
      void thread.terminate();
    });
    thread.on('error', (error) => {
      settle ??= () => reject(error);
    });
    thread.on('exit', (code) =>
      settle === undefined
        ? reject(
            new Error(`isolate-host template: the decode thread exited (${code}) with no result`),
          )
        : settle(),
    );
  });
}

const key = ({ id, version }: TemplateIdentity): string => `${id}\0${version}`;
/** Templates by identity, for the process's life. */
const registered = new Map<string, Template>();
/** Artifacts by their bytes' sha256: one decode per artifact, concurrent calls included. */
const byArtifact = new Map<string, Promise<Template>>();

/** The template of `artifact`, decoded at most once in this process. */
export function templateOf(artifact: unknown): Promise<Template> {
  if (!(artifact instanceof Uint8Array))
    return Promise.reject(
      coded(new TypeError('The "artifact" argument must be a Uint8Array'), 'ERR_INVALID_ARG_TYPE'),
    );
  const digest = createHash('sha256').update(artifact).digest('hex');
  let template = byArtifact.get(digest);
  if (template === undefined) {
    // The bytes at the call: the caller may change its buffer while the thread decodes.
    const bytes = new Uint8Array(artifact);
    template = Promise.all([decodeOffThread(bytes), loadCodec()]).then(([d, c]) => {
      const identity = { id: d.id, version: d.version };
      const known = registered.get(key(identity));
      if (known !== undefined) return known;
      const { pack, budget } = d;
      const decoded = { identity, key: key(identity), pack, index: c.templateIndex(pack), budget };
      registered.set(decoded.key, decoded);
      return decoded;
    });
    byArtifact.set(digest, template);
    // A refused artifact is not kept: the same bytes are refused again, by the same check.
    template.catch(() => byArtifact.delete(digest));
  }
  return template;
}

/** The registered template of `identity`; an unknown one is a named error. */
export function registeredTemplate(identity: TemplateIdentity): Template {
  const template =
    typeof identity.id === 'string' && typeof identity.version === 'string'
      ? registered.get(key(identity))
      : undefined;
  if (template === undefined)
    throw coded(
      new Error(
        `isolate-host template: no template ${String(identity.id)}@${String(identity.version)} is registered in this process`,
      ),
      'ERR_ISOLATE_HOST_TEMPLATE_UNKNOWN',
    );
  return template;
}

/** Decode `artifact` once for this process; `createSandbox({ template })` then takes the identity. */
export async function registerTemplate(artifact: Uint8Array): Promise<TemplateIdentity> {
  try {
    const { identity } = await templateOf(artifact);
    return { ...identity };
  } catch (error) {
    // No frame or path of this process reaches the caller (ADR-0568 §7).
    // Defined, not assigned: a decode thread's own error comes with a read-only `stack`.
    if (error instanceof Error)
      Object.defineProperty(error, 'stack', {
        value: `${error.name}: ${error.message}`,
        writable: true,
        configurable: true,
      });
    throw error;
  }
}
