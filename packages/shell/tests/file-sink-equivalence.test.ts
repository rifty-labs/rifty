/**
 * A redirect behind a guard defers a turn's writes into one mutation. Contract: indistinguishable
 * from sending each chunk at once (a sink with no guard), bar the number of mutations. Generated
 * scripts over the real sink and the real memory store; the oracle is the same script unguarded.
 */
import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type FileAccess, type FileSink, openOutput } from '../src/fds.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

type GuardKind = 'none' | 'sync' | 'later' | 'writes' | 'mutates';
type Step =
  | { readonly kind: 'write'; readonly sink: number }
  | { readonly kind: 'wait'; readonly turns: 'microtask' | 'microtasks' | 'task' };
interface Case {
  readonly label: string;
  readonly sinks: readonly { readonly file: string; readonly append: boolean }[];
  readonly steps: readonly Step[];
  readonly shared: boolean;
  readonly guard: GuardKind;
  /** Steps run before the end; `steps.length`: a normal end, fewer: killed mid-stream. */
  readonly until: number;
}

const GUARDS: readonly GuardKind[] = ['none', 'sync', 'later', 'writes', 'mutates'];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const CASES_PER_SEED = 120;
/** Microtasks settle may take; a real one needs tens. */
const BUDGET = 20_000;

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generate(seed: number): Case[] {
  const rand = prng(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
  return Array.from({ length: CASES_PER_SEED }, (_, n) => {
    const sinks = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => ({
      file: pick(['/a', '/b', '/c']),
      append: rand() < 0.6,
    }));
    const steps: Step[] = Array.from({ length: 1 + Math.floor(rand() * 12) }, () =>
      rand() < 0.3
        ? { kind: 'wait', turns: pick(['microtask', 'microtasks', 'task'] as const) }
        : { kind: 'write', sink: Math.floor(rand() * sinks.length) },
    );
    const until = rand() < 0.3 ? Math.floor(rand() * steps.length) : steps.length;
    return {
      label: `seed ${seed} case ${n}`,
      sinks,
      steps,
      shared: rand() < 0.5,
      guard: pick(GUARDS),
      until,
    };
  });
}

/** The store, and every range write in the order it landed. */
class LoggingFs extends MemoryFsSync {
  readonly landed: { readonly path: string; readonly bytes: Uint8Array }[] = [];
  override writeFileRangeSync(path: string, data: Uint8Array, position: number | null): number {
    this.landed.push({ path, bytes: data.slice() });
    return super.writeFileRangeSync(path, data, position);
  }
}

interface Observed {
  readonly files: Record<string, string>;
  /** Tokens, the guard's own included, in the order their writes were made… */
  readonly written: readonly string[];
  /** …and in the order they reached the store across sinks. */
  readonly landed: readonly string[];
  readonly settled: boolean;
  /** Guard calls on the script's files. */
  readonly mutations: number;
}

const turn = async (turns: 'microtask' | 'microtasks' | 'task'): Promise<void> => {
  if (turns === 'task') await new Promise((resolve) => setTimeout(resolve, 0));
  else for (let n = turns === 'microtask' ? 1 : 4; n > 0; n--) await null;
};

/** Settle every sink, or report a spin instead of hanging the suite. */
async function settleWithin(sinks: readonly FileSink[]): Promise<boolean> {
  let done = false;
  const all = Promise.all(sinks.map((sink) => sink.settle())).then(() => {
    done = true;
  });
  for (let n = 0; n < BUDGET && !done; n++) await null;
  if (done) return true;
  // Release the spin: the case fails on what never landed.
  for (const sink of sinks) Reflect.set(sink, 'draining', undefined);
  await all;
  return false;
}

async function run(c: Case, guarded: boolean): Promise<Observed> {
  const fs = new LoggingFs();
  const kind = guarded ? c.guard : 'none';
  /** The producer's one buffer, overwritten after each write. */
  const buffer = new Uint8Array(8);
  let mutations = 0;
  /** Each token as its write returns: the order bytes enter the sinks. */
  const written: string[] = [];
  /** Opened, so the guard writes too: the script's turns begin. */
  let audit: FileSink | undefined;
  let auditing = false;
  let guardCall = 0;
  let audits = 0;
  const guard: VfsMutationGuard | undefined =
    kind === 'none'
      ? undefined
      : (intents, apply) => {
          const script = intents.some((intent) => 'path' in intent && intent.path !== '/audit');
          if (script) mutations++;
          if (kind === 'sync') return apply();
          if (kind === 'mutates') {
            buffer.fill(0x21);
            return apply();
          }
          if (kind === 'writes') {
            if (script && auditing) {
              const text = `L${audits++};`;
              audit!.write(text);
              written.push(text.slice(0, -1));
            }
            return apply();
          }
          const wait = (guardCall++ % 3) + 1;
          return (async () => {
            for (let n = wait; n > 0; n--) await null;
            return await apply();
          })();
        };
  const at: FileAccess = { fs, guard, cwd: '/' };
  if (kind === 'writes') audit = (await openOutput(at, '/audit', true)).sink;
  const sinks: FileSink[] = [];
  for (const { file, append } of c.sinks) sinks.push((await openOutput(at, file, append)).sink!);
  fs.landed.length = 0;
  mutations = 0;
  auditing = audit !== undefined;

  let token = 0;
  for (const step of c.steps.slice(0, c.until)) {
    if (step.kind === 'wait') {
      await turn(step.turns);
      continue;
    }
    const text = `${String(token++).padStart(3, '0')};`;
    const sink = sinks[step.sink]!;
    if (c.shared) {
      enc.encodeInto(text, buffer);
      sink.write(buffer.subarray(0, text.length));
      buffer.fill(0x23);
    } else sink.write(text);
    written.push(text.slice(0, -1));
  }
  const settled = await settleWithin(audit === undefined ? sinks : [...sinks, audit]);

  const files = Object.fromEntries(
    [...new Set(c.sinks.map((sink) => sink.file))].map((file) => [
      file,
      dec.decode(fs.readFileBytesSync(file)),
    ]),
  );
  if (audit !== undefined) files['/audit'] = dec.decode(fs.readFileBytesSync('/audit'));
  const landed = fs.landed.flatMap((write) => dec.decode(write.bytes).split(';').slice(0, -1));
  return { files, written, landed, settled, mutations };
}

/** Token → the sink that wrote it, in script order. */
function writers(c: Case): string[] {
  return c.steps
    .slice(0, c.until)
    .flatMap((step) => (step.kind === 'write' ? [String(step.sink)] : []));
}

const bySink = (c: Case, order: readonly string[]): string[][] => {
  const of = writers(c);
  return c.sinks.map((_, sink) => order.filter((token) => of[Number(token)] === String(sink)));
};

describe('FileSink behind a guard sends as an unguarded sink would', () => {
  it('per-file bytes and cross-sink order equal the unguarded oracle; settle returns; every guard', async () => {
    const wrong: string[] = [];
    /** Declared (ADR-0667): behind a guard that answers later, order across sinks is as on main. */
    let asOnMain = 0;
    for (const seed of SEEDS) {
      for (const c of generate(seed)) {
        const [head, oracle] = [await run(c, true), await run(c, false)];
        const where = `${c.label} ${JSON.stringify(c)}`;
        if (!head.settled) wrong.push(`settle spun: ${where}`);
        if (head.mutations > writers(c).length) wrong.push(`more mutations than writes: ${where}`);
        const audit = head.written.filter((token) => token.startsWith('L'));
        const files = {
          ...oracle.files,
          ...(c.guard === 'writes' ? { '/audit': audit.map((t) => `${t};`).join('') } : {}),
        };
        const same =
          JSON.stringify(head.files) === JSON.stringify(files) &&
          JSON.stringify(head.landed) === JSON.stringify(head.written);
        if (same) continue;
        if (
          c.guard === 'later' &&
          JSON.stringify(bySink(c, head.landed)) === JSON.stringify(bySink(c, head.written))
        ) {
          asOnMain++;
          continue;
        }
        wrong.push(
          `${JSON.stringify({ head: [head.files, head.landed], oracle: [files, head.written] })}: ${where}`,
        );
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(wrong.length).toBe(0);
    // The declared difference still exists: else it is dead and goes.
    expect(asOnMain).toBeGreaterThan(0);
  });
});
