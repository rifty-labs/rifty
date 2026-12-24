/**
 * Runs the server close matrix in parts, each a process of its own (`server-close-matrix.part.ts`).
 * Kept apart: cells that throw (Node pools its parsers, and one a listener threw out of answers a
 * later cell with 400), answers of 1 MiB (they keep a process busy) and killed clients (Node 24.16's Web Locks spin when a thread dies beside
 * waits that were aborted).
 */
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRealm } from './realm-build.ts';
import type { Part, PartRun } from './server-close-matrix.part.ts';
import { type Cell, type Outcome, isBig } from './server-close-matrix.ts';

export interface MatrixRun extends Omit<PartRun, 'outcomes'> {
  readonly outcomes: ReadonlyMap<string, Outcome>;
}

/** Processes for each kind of cells: they mostly wait. */
const PARTS = { quiet: 4, big: 2, killed: 1, throws: 1 } as const;

function runPart(entry: string, part: Part): Promise<PartRun> {
  return new Promise((resolve, reject) => {
    const child = fork(entry, { execArgv: [] });
    child.once('message', (run) => resolve(run as PartRun));
    child.once('exit', (code) => reject(new Error(`a part of the matrix exited with ${code}`)));
    child.send(part);
  });
}

/** `repo`: whose rifty; absent: Node's own modules. */
export async function runMatrix(cells: readonly Cell[], repo?: string): Promise<MatrixRun> {
  const dir = mkdtempSync(join(tmpdir(), 'server-close-matrix-'));
  const entry = join(dir, 'realm.mjs');
  try {
    await buildRealm(
      `import { lib } from 'lib'; import { isMainThread } from 'node:worker_threads'; import { servePart } from './server-close-matrix.part.ts'; import { runRealm } from './server-close-matrix.realm.ts'; isMainThread ? servePart() : runRealm(lib);`,
      entry,
      repo,
    );
    const places = Object.fromEntries(cells.map((cell, place) => [cell.id, place]));
    const kind = (cell: Cell): keyof typeof PARTS =>
      cell.throws
        ? 'throws'
        : cell.leaver === 'killed-client'
          ? 'killed'
          : isBig(cell)
            ? 'big'
            : 'quiet';
    const parts = Object.entries(PARTS).flatMap(([name, count]) => {
      const own = cells.filter((cell) => kind(cell) === name);
      return Array.from({ length: count }, (_, i) => own.filter((_cell, n) => n % count === i));
    });
    const runs = await Promise.all(
      parts
        .filter((part) => part.length > 0)
        .map((part) => runPart(entry, { cells: part, places, node: repo === undefined })),
    );
    return {
      outcomes: new Map(runs.flatMap((run) => [...run.outcomes])),
      held: runs.some((run) => run.held),
      uncaught: runs.flatMap((run) => run.uncaught),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
