import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Shell } from '@riftydev/shell';
import { type VfsMutationGuard, guardVfsMutations } from '@riftydev/vfs';
import { describe, expect, it } from 'vitest';
import type { PackageInstallExecution } from './package-acquisition-authority.ts';
import {
  NO_SHADOWS,
  OTHER,
  OTHER_ROOT,
  type Stack,
  encoder,
  gate,
  nextTask,
  stack,
} from './test-fixtures/owner-inline-stack.ts';

/** ADR-0667 §Entry points: every entry into the project VFS that goes through the admission gate,
 * issued after another, applies after it — for every pair, gate state and arrival offset. */

/** The entry points through the gate (ADR-0667 §Entry points), each as the code calls it. */
const ENTRIES = ['guest', 'pty', 'commit', 'recoverable', 'replace', 'read'] as const;
type Entry = (typeof ENTRIES)[number];
const STATES = ['idle', 'barrier', 'opening', 'fifo-busy', 'install-window'] as const;
type GateState = (typeof STATES)[number];
const OFFSETS = ['same-turn', 'microtask', 'microtasks', 'task'] as const;
type Offset = (typeof OFFSETS)[number];

/** Out of arrival order by design, as on main; anything else out of order is red. */
const EXCEPTIONS: readonly {
  readonly name: string;
  readonly reason: string;
  /** `arrived`: the two entries' kinds in the order they reached the gate. */
  readonly applies: (cell: Cell, arrived: readonly Entry[]) => boolean;
}[] = [
  {
    name: 'read-slot',
    reason:
      'a consistent read takes its FIFO slot in its barrier critical step: an entry still held at the gate when it is requested (by another barrier, or a replace / recoverable mutation by its own) is not admitted, the read runs before it (ADR-0667, as on main)',
    applies: (cell, arrived) =>
      arrived[1] === 'read' &&
      (cell.state === 'barrier' ||
        cell.state === 'opening' ||
        arrived[0] === 'replace' ||
        arrived[0] === 'recoverable'),
  },
  {
    name: 'window-pass',
    reason:
      'a running install keeps an entry it does not pass (a project replace) in the FIFO; a write beside its scripts passes in its turn (ADR-0309)',
    applies: (cell, arrived) =>
      cell.state === 'install-window' && arrived[0] === 'replace' && arrived[1] !== 'replace',
  },
];

interface Cell {
  readonly first: Entry;
  readonly second: Entry;
  readonly state: GateState;
  readonly offset: Offset;
}

/** `a` = issued first, `b` second: `a:guest`, `b:commit`… */
type Tagged = `${'a' | 'b'}:${Entry}`;
interface Observed {
  readonly arrived: readonly Tagged[];
  readonly applied: readonly Tagged[];
  readonly failures: readonly string[];
}

const wait = async (offset: Exclude<Offset, 'same-turn'>): Promise<void> => {
  if (offset === 'task') return nextTask();
  const count = offset === 'microtask' ? 1 : 5;
  for (let turn = 0; turn < count; turn += 1) await Promise.resolve();
};

/** One cell on the real owner stack: `first` issued, then `second` at `offset`. */
async function observe(cell: Cell): Promise<Observed> {
  const h: Stack = await stack();
  await nextTask();
  const arrived: Tagged[] = [];
  const applied: Tagged[] = [];
  const failures: string[] = [];
  const commits = new Map<'a' | 'b', Tagged>();
  const path = (tag: 'a' | 'b') => `${h.root}/src/order-${tag}.txt`;
  /** A commit is applied by the owner: seen once its file exists, before anything applied after. */
  const witness = (): void => {
    for (const [tag, entry] of commits) {
      if (!h.authority.existsSync(path(tag))) continue;
      commits.delete(tag);
      applied.push(entry);
    }
  };
  const unsubscribe = h.vfs.subscribeRevisions(witness);
  const apply = (entry: Entry, tag: 'a' | 'b'): void => {
    witness();
    applied.push(`${tag}:${entry}`);
    h.authority.writeFileSync(path(tag), encoder.encode(tag));
  };
  const settled: Promise<unknown>[] = [];
  const track = (entry: Entry, value: unknown): void => {
    settled.push(
      Promise.resolve(value).catch((error: unknown) => {
        failures.push(`${entry}: ${String(error)}`);
      }),
    );
  };

  const issue = (entry: Entry, tag: 'a' | 'b'): void => {
    const tagged: Tagged = `${tag}:${entry}`;
    switch (entry) {
      case 'guest':
        arrived.push(tagged);
        track(
          entry,
          guardVfsMutations(h.guard, [{ kind: 'write', path: path(tag) }], () => apply(entry, tag)),
        );
        return;
      case 'pty': {
        // Arrives when it calls the guard: its redirect's open, after the line is read.
        let first = true;
        const guard: VfsMutationGuard = (intents, mutate) => {
          if (!first) return h.vfs.mutationGuard(intents, mutate);
          first = false;
          arrived.push(tagged);
          return h.vfs.mutationGuard(intents, () => {
            witness();
            applied.push(tagged);
            return mutate();
          });
        };
        const shell = new Shell({ cwd: h.root, fileSystem: h.authority, mutationGuard: guard });
        track(
          entry,
          shell.run(`echo ${tag} > src/order-${tag}.txt`).then((result) => {
            if (result.exitCode !== 0) throw new Error(result.stderr);
          }),
        );
        return;
      }
      case 'commit':
        arrived.push(tagged);
        commits.set(tag, tagged);
        track(
          entry,
          Promise.resolve(
            h.vfs.handleFrame({
              type: 'rifty:owner-vfs-commit',
              request: {
                kind: 'write',
                operationId: `commit-${tag}`,
                path: path(tag),
                data: encoder.encode(tag),
                expectedVersion: null,
              },
            }),
          ).then(() => {
            const terminal = h.frames.find(
              (frame) =>
                frame.type === 'rifty:owner-vfs-commit-ack' &&
                frame.operationId === `commit-${tag}`,
            );
            if (terminal?.type !== 'rifty:owner-vfs-commit-ack' || !terminal.ok)
              throw new Error(`commit ${tag}: ${JSON.stringify(terminal)}`);
          }),
        );
        return;
      case 'recoverable':
        arrived.push(tagged);
        track(
          entry,
          h.vfs.recoverableMutation([{ kind: 'write', path: path(tag) }], () => {
            apply(entry, tag);
            return { status: 'committed', value: null };
          }),
        );
        return;
      case 'replace':
        arrived.push(tagged);
        track(
          entry,
          h.vfs.recoverableProjectReplace(
            () => {},
            () => {
              apply(entry, tag);
              return { status: 'committed', value: null };
            },
          ),
        );
        return;
      case 'read':
        arrived.push(tagged);
        track(
          entry,
          h.vfs.readConsistent(() => {
            witness();
            applied.push(tagged);
          }),
        );
        return;
      default: {
        const unknown: never = entry;
        throw new Error(`no entry ${String(unknown)}`);
      }
    }
  };

  const both = (): void | Promise<void> => {
    issue(cell.first, 'a');
    if (cell.offset === 'same-turn') return issue(cell.second, 'b');
    return wait(cell.offset).then(() => issue(cell.second, 'b'));
  };
  /** The state holds until both reached the gate (a shell's redirect calls it a few turns later). */
  const arrival = async (): Promise<void> => {
    for (let task = 0; arrived.length < 2 && task < 20; task += 1) await nextTask();
    if (arrived.length < 2) failures.push(`arrived only ${String(arrived)}`);
  };

  switch (cell.state) {
    case 'idle':
      await both();
      await arrival();
      break;
    case 'barrier':
    case 'opening': {
      const read = gate();
      const holding = h.vfs.readConsistent(() => read.hold());
      await read.entered;
      let issued: void | Promise<void> = undefined;
      if (cell.state === 'opening') {
        // Issued by a write the gate releases, while it drains.
        let armed = true;
        const stop = h.vfs.subscribeRevisions(() => {
          if (!armed) return;
          armed = false;
          stop();
          issued = both();
        });
        track('guest', h.write('released.txt'));
      } else {
        issued = both();
      }
      if (cell.state === 'barrier') await arrival();
      read.open();
      await holding;
      await issued;
      await arrival();
      break;
    }
    case 'fifo-busy': {
      const held = gate();
      h.ahead.reset = () => held.hold();
      const reset = h.packages.dispatch({ type: 'reset', target: { root: OTHER_ROOT } });
      await held.entered;
      await both();
      await arrival();
      held.open();
      await reset;
      break;
    }
    case 'install-window': {
      const scripts = gate();
      h.ahead.install = async (_command, execution: PackageInstallExecution) => {
        await execution.duringScripts(NO_SHADOWS, () => scripts.hold());
        throw new Error('held install ends');
      };
      const install = h.packages
        .dispatch({ type: 'terminal-install', project: OTHER, argv: [] })
        .catch(() => undefined);
      await scripts.entered;
      await both();
      await arrival();
      scripts.open();
      await install;
      break;
    }
    default: {
      const unknown: never = cell.state;
      throw new Error(`no state ${String(unknown)}`);
    }
  }
  await Promise.all(settled);
  for (let task = 0; task < 3; task += 1) await nextTask();
  witness();
  unsubscribe();
  for (const error of h.fatal) failures.push(`fatal: ${String(error)}`);
  return { arrived, applied, failures };
}

const CELLS: readonly Cell[] = ENTRIES.flatMap((first) =>
  ENTRIES.flatMap((second) =>
    STATES.flatMap((state) => OFFSETS.map((offset) => ({ first, second, state, offset }))),
  ),
);

const label = (cell: Cell) => `${cell.first}→${cell.second} ${cell.state} ${cell.offset}`;

const here = (path: string) => join(import.meta.dirname, path);
const occurrences = (source: string, name: string) =>
  source.match(new RegExp(`\\b${name.replace('.', '\\.')}\\b`, 'gu'))?.length ?? 0;

describe('project VFS entries apply in arrival order (ADR-0667 §Entry points)', () => {
  it('the entries are the project VFS surface and its admissions, no more', async () => {
    const h = await stack();
    // Each member: an entry of ENTRIES, or why it is none.
    const surface: Record<string, string> = {
      mutationGuard: 'guest, pty',
      handleFrame: 'commit; durability, snapshot and reads admit nothing',
      recoverableMutation: 'recoverable',
      recoverableProjectReplace: 'replace',
      readConsistent: 'read',
      publicationBarrier: 'a barrier, no FIFO slot',
      publishSnapshot: 'no admission',
      subscribeRevisions: 'no admission',
      close: 'refuses',
    };
    expect(Object.keys(h.vfs).sort()).toEqual(Object.keys(surface).sort());
    // A new admission path names one of these: give it its row in ENTRIES and ADR-0667.
    const source = readFileSync(here('workbench-project-vfs.ts'), 'utf8');
    expect(
      Object.fromEntries(
        ['enterAdmission', 'afterGateNow', 'withPublicationBarrier', 'activePackageMutations'].map(
          (name) => [name, occurrences(source, name)],
        ),
      ),
    ).toEqual({
      // definition; admitMutationNow (guest, pty, recoverable); replace; commit
      enterAdmission: 4,
      // definition; admitMutationNow; replace; commit
      afterGateNow: 4,
      // definition; publicationBarrier; readConsistent; recoverable; replace; pump
      withPublicationBarrier: 6,
      // definition; readConsistent
      activePackageMutations: 2,
    });
    await h.vfs.close();
  });

  it('what enters the package FIFO beside the gate is named', () => {
    // Writers into the package FIFO not through the project VFS (ADR-0667 §Entry points, as on main).
    const beside: Record<string, string> = {
      'glue/package-mutation-executor.ts': 'the executor itself',
      'workers/owner-package-state.ts': 'template node_modules seed, at project open',
      'workers/workbench-owner-runtime.ts': 'starter initial commit, at project open',
      'workers/playground-session-tools-owner.ts':
        'SCM writes: backlog playground/scm-mutations-bypass-project-vfs-admission',
      'workers/workbench-project-vfs.ts': 'the gate',
    };
    const root = here('..');
    const found: string[] = [];
    for (const dir of ['glue', 'workers', 'workbench'])
      for (const name of readdirSync(join(root, dir))) {
        if (!name.endsWith('.ts') || /\.test\.ts$/u.test(name)) continue;
        const text = readFileSync(join(root, dir, name), 'utf8');
        if (
          /mutations\.guardedMutation(?:Now)?\(|packageMutations\.(?:guardedMutation|reset|dispatch)/u.test(
            text,
          )
        )
          found.push(`${dir}/${name}`);
      }
    expect(found.sort()).toEqual(Object.keys(beside).sort());
  });

  it('every pair, gate state and arrival offset: applied as arrived, but for the named exceptions', async () => {
    const wrong: string[] = [];
    const excepted = new Map<string, number>();
    for (const cell of CELLS) {
      const { arrived, applied, failures } = await observe(cell);
      if (failures.length > 0 || arrived.length !== 2 || applied.length !== 2) {
        wrong.push(`${label(cell)}: arrived ${arrived} applied ${applied} ${failures}`);
        continue;
      }
      if (applied[0] === arrived[0] && applied[1] === arrived[1]) continue;
      const kinds = arrived.map((tagged) => tagged.slice(2) as Entry);
      const exception = EXCEPTIONS.find((candidate) => candidate.applies(cell, kinds));
      if (exception === undefined) {
        wrong.push(`${label(cell)}: arrived ${arrived} applied ${applied}`);
        continue;
      }
      excepted.set(exception.name, (excepted.get(exception.name) ?? 0) + 1);
    }
    expect(wrong).toEqual([]);
    expect(CELLS).toHaveLength(720);
    // Each exception still names cells it excuses: one no cell needs is gone, delete it.
    expect([...excepted.keys()].sort()).toEqual(EXCEPTIONS.map(({ name }) => name).sort());
  }, 600_000);
});
