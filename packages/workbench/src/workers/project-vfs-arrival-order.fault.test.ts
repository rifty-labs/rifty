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
/** Microtask checkpoints between the two issues, measured in each cell. */
const MICROTASKS = { microtask: 1, microtasks: 5 } as const;
/** Cells no state can give: why. */
const NOT_CELLS = {
  'pty first, opening':
    "a PTY redirect calls the guard turns after its line starts: it cannot arrive inside the gate's synchronous open",
} as const;

/** Out of arrival order by design, as on main; anything else out of order is red. An exception
 * excuses a cell only if it explains each pair applied against arrival (`earlier` arrived first). */
const EXCEPTIONS: readonly {
  readonly name: string;
  readonly reason: string;
  readonly explains: (cell: Cell, earlier: Entry, later: Entry) => boolean;
}[] = [
  {
    name: 'read-slot',
    reason:
      'a consistent read takes its FIFO slot in its barrier critical step: an entry still held at the gate when it is requested (by another barrier, or a replace / recoverable mutation by its own) is not admitted, the read runs before it; never before another read (ADR-0667, as on main)',
    explains: (cell, earlier, later) =>
      later === 'read' &&
      earlier !== 'read' &&
      (cell.state === 'barrier' ||
        cell.state === 'opening' ||
        earlier === 'replace' ||
        earlier === 'recoverable'),
  },
  {
    name: 'window-pass',
    reason:
      'a running install keeps an entry it does not pass (a project replace) in the FIFO; a write beside its scripts passes in its turn (ADR-0309)',
    explains: (cell, earlier, later) =>
      cell.state === 'install-window' && earlier === 'replace' && later !== 'replace',
  },
];

interface Cell {
  readonly first: Entry;
  readonly second: Entry;
  readonly state: GateState;
  readonly offset: Offset;
}

/** `a` = issued first, `b` second, `w` = the write still held while the gate opens. */
type Tag = 'a' | 'b' | 'w';
type Tagged = `${Tag}:${Entry}`;
interface Observed {
  readonly arrived: readonly Tagged[];
  readonly applied: readonly Tagged[];
  readonly failures: readonly string[];
}

/** One cell on the real owner stack: `first` issued, then `second` at `offset`. */
async function observe(cell: Cell): Promise<Observed> {
  const h: Stack = await stack();
  await nextTask();
  const arrived: Tagged[] = [];
  const applied: Tagged[] = [];
  const failures: string[] = [];
  const commits = new Map<Tag, Tagged>();
  const path = (tag: Tag) => `${h.root}/src/order-${tag}.txt`;
  /** A commit is applied by the owner: seen once its file exists, before anything applied after. */
  const witness = (): void => {
    for (const [tag, entry] of commits) {
      if (!h.authority.existsSync(path(tag))) continue;
      commits.delete(tag);
      applied.push(entry);
    }
  };
  const unsubscribe = h.vfs.subscribeRevisions(witness);
  const apply = (entry: Entry, tag: Tag): void => {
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

  const issue = (entry: Entry, tag: Tag): void => {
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

  const both = async (): Promise<void> => {
    if (cell.state === 'opening' && applied.includes('w:guest'))
      failures.push('the pair is issued after the gate finished opening');
    issue(cell.first, 'a');
    if (cell.offset === 'same-turn') return issue(cell.second, 'b');
    if (cell.offset === 'task') {
      await nextTask();
      return issue(cell.second, 'b');
    }
    let ticks = 0;
    const tick = (): void => {
      ticks += 1;
      if (ticks < 50) queueMicrotask(tick);
    };
    queueMicrotask(tick);
    for (let turn = MICROTASKS[cell.offset]; turn > 0; turn -= 1) await null;
    if (ticks !== MICROTASKS[cell.offset]) failures.push(`issued ${ticks} microtasks apart`);
    issue(cell.second, 'b');
  };
  const pair = (): number => arrived.filter((tagged) => !tagged.startsWith('w:')).length;
  /** The state holds until both reached the gate (a shell's redirect calls it a few turns later). */
  const arrival = async (): Promise<void> => {
    for (let task = 0; pair() < 2 && task < 20; task += 1) await nextTask();
    if (pair() < 2) failures.push(`arrived only ${String(arrived)}`);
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
      let issued: Promise<void> | undefined;
      if (cell.state === 'opening') {
        // Two writes held: the first's publication, as the gate opens, issues the pair while the
        // second is still in its list.
        let armed = true;
        const stop = h.vfs.subscribeRevisions(() => {
          if (!armed) return;
          armed = false;
          stop();
          issued = both();
        });
        track('guest', h.write('released.txt'));
        issue('guest', 'w');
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
    STATES.flatMap((state) =>
      first === 'pty' && state === 'opening'
        ? []
        : OFFSETS.map((offset) => ({ first, second, state, offset })),
    ),
  ),
);

/** The cells each exception excuses: `pair state offsets` (`*`: every offset). */
const EXCEPTED_CELLS: Record<string, readonly string[]> = {
  'read-slot': [
    'guest→read barrier *',
    'guest→read opening same-turn',
    'pty→read barrier task',
    'commit→read barrier *',
    'commit→read opening same-turn',
    'recoverable→read idle same-turn,microtask',
    'recoverable→read barrier *',
    'recoverable→read opening same-turn,microtask,microtasks',
    'recoverable→read fifo-busy same-turn,microtask',
    'recoverable→read install-window same-turn,microtask',
    'replace→read idle same-turn,microtask',
    'replace→read barrier *',
    'replace→read opening same-turn,microtask,microtasks',
    'replace→read fifo-busy same-turn,microtask',
    'replace→read install-window *',
    'read→guest opening *',
    'read→pty opening *',
    'read→commit opening *',
    'read→recoverable opening *',
    'read→replace opening *',
    'read→read opening *',
  ],
  'window-pass': [
    'pty→replace install-window same-turn,microtask,microtasks',
    'replace→guest install-window *',
    'replace→pty install-window *',
    'replace→commit install-window *',
    'replace→recoverable install-window *',
  ],
};
const EXCEPTED = Object.fromEntries(
  Object.entries(EXCEPTED_CELLS).map(([name, rows]) => [
    name,
    rows.flatMap((row) => {
      const [pair, state, offsets] = row.split(' ') as [string, string, string];
      return (offsets === '*' ? OFFSETS : offsets.split(',')).map(
        (offset) => `${pair} ${state} ${offset}`,
      );
    }),
  ]),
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
        [
          'enterAdmission',
          'afterGateNow',
          'withPublicationBarrier',
          'activePackageMutations',
          'admitMutationNow',
          'queueOf',
        ].map((name) => [name, occurrences(source, name)]),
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
      // definition; mutationGuard (guest, pty); recoverable
      admitMutationNow: 3,
      // definition; activePackageMutations; admitMutationNow; replace; commit
      queueOf: 5,
    });
    await h.vfs.close();
  });

  it('what enters the package FIFO beside the gate is named, call by call', () => {
    // Calls into the package FIFO not through the project VFS (ADR-0667 §Entry points, as on main).
    const beside: Record<string, readonly [number, string]> = {
      'glue/npm-shell-command.ts': [1, 'terminal install (dispatch)'],
      'glue/package-mutation-executor.ts': [
        4,
        'the executor: reset, package.json edit, its own guarded mutations',
      ],
      'workers/owner-package-state.ts': [
        4,
        'template node_modules seed; activate, ensure, project switch',
      ],
      'workers/package-acquisition-authority.ts': [1, 'the FIFO itself'],
      'workers/playground-archive-integration.ts': [
        1,
        'armed archive recovery, at project open and before export',
      ],
      'workers/playground-session-tools-owner.ts': [
        1,
        'SCM writes: backlog playground/scm-mutations-bypass-project-vfs-admission',
      ],
      'workers/workbench-owner-runtime.ts': [1, 'starter initial commit, at project open'],
      'workers/workbench-project-vfs.ts': [
        5,
        'the gate: queueOf (guarded mutation, reset), readConsistent slot, admitMutationNow, replace',
      ],
    };
    const call =
      /\.dispatch\(|\.guardedMutation(?:Now)?\(|\.packageJsonEdit\(|\b(?:mutations|packageMutations|queueOf\([^)]*\))\.reset\(/gu;
    const root = here('..');
    const found: Record<string, number> = {};
    const scan = (dir: string): void => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const at = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== 'test-fixtures') scan(at);
          continue;
        }
        if (!entry.name.endsWith('.ts') || /\.test(?:-fixture)?\.ts$/u.test(entry.name)) continue;
        const calls = readFileSync(join(root, at), 'utf8').match(call)?.length ?? 0;
        if (calls > 0) found[at] = calls;
      }
    };
    for (const dir of ['glue', 'workers', 'workbench']) scan(dir);
    expect(found).toEqual(
      Object.fromEntries(Object.entries(beside).map(([file, [calls]]) => [file, calls])),
    );
  });

  it('every pair, gate state and arrival offset: applied as arrived, but for the named exceptions', async () => {
    const wrong: string[] = [];
    const excepted = new Map<string, string[]>();
    for (const cell of CELLS) {
      const { arrived, applied, failures } = await observe(cell);
      const count = cell.state === 'opening' ? 3 : 2;
      if (failures.length > 0 || arrived.length !== count || applied.length !== count) {
        wrong.push(`${label(cell)}: arrived ${arrived} applied ${applied} ${failures}`);
        continue;
      }
      if (applied.every((tagged, at) => tagged === arrived[at])) continue;
      const kind = (tagged: Tagged) => tagged.slice(2) as Entry;
      const inverted = arrived.flatMap((earlier, at) =>
        arrived
          .slice(at + 1)
          .filter((later) => applied.indexOf(later) < applied.indexOf(earlier))
          .map((later) => [kind(earlier), kind(later)] as const),
      );
      const exception = EXCEPTIONS.find((candidate) =>
        inverted.every(([earlier, later]) => candidate.explains(cell, earlier, later)),
      );
      if (exception === undefined) {
        wrong.push(`${label(cell)}: arrived ${arrived} applied ${applied}`);
        continue;
      }
      excepted.set(exception.name, [...(excepted.get(exception.name) ?? []), label(cell)]);
    }
    expect(wrong).toEqual([]);
    expect(CELLS).toHaveLength(
      720 - Object.keys(NOT_CELLS).length * ENTRIES.length * OFFSETS.length,
    );
    // Exactly these cells are excused: one more is out of order, one fewer is an exception grown
    // past what it needs.
    expect(Object.fromEntries(excepted)).toEqual(EXCEPTED);
  }, 600_000);
});
