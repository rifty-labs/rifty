/**
 * The install-record guard (COI) over generated calls (`fixtures/install-record-sweep.ts`), each run
 * twice: with `treeOutcome` as it is, and with no outcome known (every call at a tree revokes: the
 * rule before E80). Node's `fs` runs the same calls over the same files. Zero, by call: an answer or
 * a record worse than before; trust over a package.json or tree that is not the installed one.
 * So while an install runs, and after each call of npm's own, if it ends there: the record of an open
 * project is never trusted where it was not before. The declared exceptions are counted.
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
  CUTS,
  INSTALLS,
  type Numbers,
  type Outcome,
  besideCalls,
  besideInstall,
  cutInstalls,
  fsCalls,
  installers,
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
    treeOutcome: (...args: Parameters<typeof real.treeOutcome>) =>
      rule.before ? null : real.treeOutcome(...args),
    assertRenameAnswers: (...args: Parameters<typeof real.assertRenameAnswers>) => {
      if (!rule.before) real.assertRenameAnswers(...args);
    },
  };
});
async function bothRules<T>(run: () => Promise<T>): Promise<readonly [T, T]> {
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
const print = (...lines: string[]) => full && console.log(lines.join('\n'));
function report(what: string, n: Numbers) {
  print(
    `${what}: ${n.cases} cases; worse ${n.worse.length}; forged ${n.forged.length}; record lost where Node changes nothing ${n.lostBefore.length} → ${n.lost.length}`,
    ...n.lost.map((l) => `  lost: ${l}`),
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
      let inside = 0;
      for (const plan of mine(shellPlans(full))) {
        const [before, now] = await bothRules(() => runShellPlan(plan));
        const own = numbers();
        judge(own, plan.join(' ; '), before, now);
        // A first call that kept the record, then one inside the tree: ADR-0307, if that one alone,
        // in the state it met, kept it before too.
        const allowed = own.forged.length > 0 && (await keptBefore(plan, before, now));
        n.cases += 1;
        n.worse.push(...own.worse);
        if (allowed) inside += own.forged.length;
        else n.forged.push(...own.forged);
      }
      print(`shell, two calls: the second inside a tree the first left (ADR-0307): ${inside}`);
      expect(report('shell', n)).toEqual({ worse: [], forged: [] });
    },
    LIMIT,
  );

  /** Whether each step that changed a root now trusted, not before, keeps its record by the rule
   * before, run from the state the steps ahead of it left. */
  async function keptBefore(
    plan: readonly string[],
    before: Outcome,
    now: Awaited<ReturnType<typeof runShellPlan>>,
  ) {
    try {
      for (const [root, trusted] of now.trusted.entries()) {
        if (!trusted || before.trusted[root]) continue;
        for (const [step, changed] of now.changed.entries()) {
          if (!changed[root]) continue;
          const alone = await runShellPlan(plan.slice(0, step + 1), (at) => {
            rule.before = at === step;
          });
          if (!alone.trusted[root]) return false;
        }
      }
      return true;
    } finally {
      rule.before = false;
    }
  }

  it(
    'while the first, the next or a cut install of the project runs, the same',
    async () => {
      for (const which of INSTALLS) {
        // What the install alone leaves, its record trusted unless it was cut.
        const alone = await besideInstall(which);
        expect(alone.trusted[0]).toBe(which !== 'cut');
        const n = numbers();
        for (const asked of mine(besideCalls(full))) {
          const [before, now] = await bothRules(() => besideInstall(which, asked));
          const same = now.trees?.map((tree, i) => tree !== alone.trees?.[i]) ?? [];
          judge(n, `${which}: ${asked.name}`, before, { ...now, touched: same });
        }
        expect(report(`beside the ${which} install`, n)).toEqual({ worse: [], forged: [] });
      }
    },
    LIMIT,
  );

  it('an install past rifty’s installer, cut after each of its calls: trusted where it was not before', async () => {
    const found: Record<string, Record<string, string>> = {};
    for (const where of Object.keys(CUTS)) {
      found[where] = {};
      for (const installer of installers) {
        if (CUTS[where]?.skip && !installer.startsWith('npm install ')) continue;
        const [before, now] = await bothRules(() => cutInstalls(installer, where));
        expect(
          now.filter((trusted, i) => !trusted && before[i]),
          'never the other way',
        ).toEqual([]);
        const more = now.filter((trusted, i) => trusted && !before[i]).length;
        if (more > 0) found[where][installer] = `${more} of ${now.length}`;
      }
    }
    print(JSON.stringify(found, null, 1));
    expect(found).toEqual(DECLARED_CUTS);
  });
});

/**
 * Trusted after a cut where the record went before. npm in a project the queue knows: none, its
 * `mkdir -p` of the project revokes. Declared (`backlog/npm-client/refused-call-at-tree-drops-record`):
 * pnpm, whose tree is whole by its `mkdir` of `node_modules`; a nested project of an earlier session;
 * a program that starts at `node_modules`.
 */
const PNPM = { 'pnpm install': '14 of 29', 'pnpm add pkg@2': '10 of 34' };
const DECLARED_CUTS = {
  'the open project': PNPM,
  'a nested project': PNPM,
  'a nested project of an earlier session': {
    'npm install --no-save pkg@2': '13 of 14',
    'npm install pkg@2': '12 of 16',
    'npm rm extra': '8 of 12',
    'pnpm install': '14 of 29',
    'pnpm add pkg@2': '13 of 34',
  },
  'the open project, by a program that starts at node_modules': {
    'npm install --no-save pkg@2': '13 of 13',
    'npm install pkg@2': '12 of 15',
  },
};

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
