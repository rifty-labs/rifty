/**
 * The install-record guard (COI) over generated calls (`fixtures/install-record-sweep.ts`), each run
 * twice: with `directoryOutcome` as it is, and with no outcome known (every call at a tree revokes:
 * the rule before E80). Node's `fs` runs the same calls over the same files. Zero, by call:
 * an answer or a record worse than before; trust over a package.json that was replaced.
 * The slice runs here; the whole set: `INSTALL_RECORD_SWEEP=full` (`full:0/4` = one shard of four),
 * which prints the numbers.
 *
 * And what the calls met: every `VfsMutationIntent` kind and every mutator either host guards at
 * the record must be among what they really asked and ran, so a new kind or a newly guarded call reds.
 */
import { readFileSync } from 'node:fs';
import type { FsSync } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
import { installStampPath } from '../../packages/workbench/src/glue/install-stamp.ts';
import { createInstallClaimFs } from '../../packages/workbench/src/workers/install-claim-fs.ts';
import type * as Guard from '../../packages/workbench/src/workers/install-claim-guard.ts';
import { createOwnerVfsAuthorityComposition } from '../../packages/workbench/src/workers/owner-vfs-authority.ts';
import {
  type Numbers,
  type Outcome,
  fsCalls,
  judge,
  numbers,
  onNode,
  runFsCall,
  runShellPlan,
  seen,
  shellPlans,
} from './fixtures/install-record-sweep.ts';

/** The rule before E80, for comparison: no outcome is known, rename has no answer of its own. */
const rule = vi.hoisted(() => ({ before: false }));
vi.mock('../../packages/workbench/src/workers/install-claim-guard.ts', async (original) => {
  const real = await original<typeof Guard>();
  return {
    ...real,
    directoryOutcome: (...args: Parameters<typeof real.directoryOutcome>) =>
      rule.before ? null : real.directoryOutcome(...args),
    assertRenameAnswers: (...args: Parameters<typeof real.assertRenameAnswers>) => {
      if (!rule.before) real.assertRenameAnswers(...args);
    },
  };
});
async function bothRules(run: () => Promise<Outcome>): Promise<readonly [Outcome, Outcome]> {
  rule.before = true;
  try {
    const before = await run();
    rule.before = false;
    return [before, await run()];
  } finally {
    rule.before = false;
  }
}

const [mode, shard = '0/1'] = (process.env.INSTALL_RECORD_SWEEP ?? 'slice').split(':');
const full = mode === 'full';
const [index = 0, count = 1] = shard.split('/').map(Number);
const mine = <T>(cases: readonly T[]) => cases.filter((_, i) => i % count === index);
const LIMIT = full ? 1_200_000 : 60_000;
function report(what: string, n: Numbers) {
  const line = `${what}: ${n.cases} cases; worse ${n.worse.length}; forged ${n.forged.length}; inside node_modules only ${n.inside.length}; record lost where Node changes nothing ${n.lostBefore.length} → ${n.lost.length}`;
  if (full)
    console.log(
      [line, ...n.inside.map((l) => `  inside: ${l}`), ...n.lost.map((l) => `  lost: ${l}`)].join(
        '\n',
      ),
    );
  return { worse: n.worse, forged: n.forged };
}

describe('generated calls at installed trees', () => {
  it(
    'fs: none answers or keeps its record worse than before, none forges trust',
    async () => {
      const n = numbers();
      for (const call of mine(fsCalls(full)))
        judge(n, call.name, ...(await bothRules(() => runFsCall(call))), await onNode(call));
      expect(report('fs', n)).toEqual({ worse: [], forged: [] });
      // What the rule is for.
      expect(n.lost.length).toBeLessThan(n.lostBefore.length);
    },
    LIMIT,
  );

  it(
    'shell: cp and mv between projects, trees and mounts, and back, the same',
    async () => {
      const n = numbers();
      for (const plan of mine(shellPlans(full)))
        judge(n, plan.join(' ; '), ...(await bothRules(() => runShellPlan(plan))));
      expect(report('shell', n)).toEqual({ worse: [], forged: [] });
    },
    LIMIT,
  );
});

/** The kinds of `VfsMutationIntent`, read off its declaration. */
function intentKinds(): string[] {
  const source = readFileSync(
    new URL('../../packages/vfs/src/mutation-intent.ts', import.meta.url),
    'utf8',
  );
  const type = source.slice(
    source.indexOf('export type VfsMutationIntent'),
    source.indexOf('export type VfsPathPreflight'),
  );
  return [...type.matchAll(/kind: ([^;]+);/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/'([a-z-]+)'/g)].map((k) => k[1] ?? ''),
  );
}

const ROOT = '/workspace';
const RECORD = installStampPath(ROOT);
const ARGS: Record<string, (path: string) => unknown[]> = {
  writeFileSync: (p) => [p, new Uint8Array([1])],
  writeFileRangeSync: (p) => [p, new Uint8Array([1]), 0],
  mkdirSync: (p) => [p, {}],
  rmSync: (p) => [p, {}],
  renameSync: (p) => ['/elsewhere', p],
  copyFileSync: (p) => ['/elsewhere', p],
  cpSync: (p) => ['/elsewhere', p, {}],
  symlinkSync: (p) => ['x', p],
  utimes: (p) => [p, 1, 1],
  lutimesSync: (p) => [p, 1, 1],
};
/** Every method of `fs`, its class's too. */
function methodsOf(fs: object): string[] {
  const names = new Set<string>();
  for (let at = fs; at !== Object.prototype; at = Object.getPrototypeOf(at) as object)
    for (const name of Object.getOwnPropertyNames(at)) names.add(name);
  return [...names].filter((name) => /Sync$|utimes$/.test(name));
}
/** The calls that meet the guard at the record: refused as reserved, or taking it away. */
function guardedCalls(make: () => FsSync): string[] {
  return methodsOf(make()).filter((name) => {
    const fs = make();
    const before = fs.readFileBytesSync(RECORD);
    try {
      const call = (fs as unknown as Record<string, (...args: unknown[]) => unknown>)[name];
      const result = call?.apply(fs, (ARGS[name] ?? ((p: string) => [p]))(RECORD));
      // A file opened on it: its write meets the guard.
      if (name === 'openFileSync')
        (result as ReturnType<FsSync['openFileSync']>).writeRangeSync(new Uint8Array([1]), 0);
    } catch (error) {
      if (/reserved install-stamp/.test(String((error as Error).message))) return true;
    }
    return !fs.existsSync(RECORD) || fs.readFileBytesSync(RECORD).join() !== before.join();
  });
}
const withRecord = <T extends FsSync>(
  fs: T,
  claims: { write(root: string, data: Uint8Array, options: { mkdirTree: boolean }): void },
): T => {
  fs.writeFileSync('/elsewhere', new Uint8Array([2]));
  fs.mkdirSync(ROOT, {});
  claims.write(ROOT, new TextEncoder().encode('{}'), { mkdirTree: true });
  return fs;
};

describe('the generated calls meet all the guard intercepts', () => {
  /** Kinds no call of a program at a tree makes, and who does. */
  const NOT_A_CALL = {
    replace: 'git checkout of a path, archive import: package-mutation-executor.test.ts',
    'replace-contents': 'git over the whole work tree: package-mutation-executor.test.ts',
  };

  it('every intent kind, by what the guard was asked', async () => {
    await meetAll();
    expect([...seen.kinds, ...Object.keys(NOT_A_CALL)].sort()).toEqual(intentKinds().sort());
  });

  it('every mutator either host guards, by what ran', async () => {
    await meetAll();
    const noCoi = guardedCalls(() => {
      const { fs, claims } = createInstallClaimFs(createMemoryFs().fsSync);
      return withRecord(fs, claims);
    });
    const coi = guardedCalls(() => {
      const { authority, installStampClaims } = createOwnerVfsAuthorityComposition(
        createMemoryFs().fsSync,
        { ownerEpoch: 'o', initialRoots: ['/'] },
      );
      return withRecord(authority, installStampClaims);
    });
    expect(coi).toContain('renameSync');
    expect(noCoi).toContain('renameSync');
    const unmet = [...new Set([...coi, ...noCoi])].filter((name) => !seen.methods.has(name));
    expect(unmet).toEqual([]);
  });

  /** Each mutator once, at the tree: alone, this block has not run the calls above. */
  async function meetAll() {
    for (const call of fsCalls(false))
      if (call.paths.every((path) => /\/(node_modules|e)$/.test(path))) await runFsCall(call);
  }
});
