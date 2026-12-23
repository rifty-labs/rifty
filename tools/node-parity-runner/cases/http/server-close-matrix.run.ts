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
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { Part, PartRun } from './server-close-matrix.part.ts';
import { type Cell, type Outcome, isBig } from './server-close-matrix.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The repository's own sources. */
export const REPO = fileURLToPath(new URL('../../../../', import.meta.url));

const NODE_LIB = `
  import http from 'node:http';
  import net from 'node:net';
  import stream from 'node:stream';
  export const lib = { http, net, stream, port: () => 0, afterDeath: async () => {}, held: () => false };
`;

/** A process serves its ports to the others as `dev-server-child-bootstrap.ts` does. */
const riftyLib = (repo: string): string => `
  import http from '${repo}/packages/net/src/http/index.ts';
  import { createServer } from '${repo}/packages/net/src/net.ts';
  import * as registry from '${repo}/packages/net/src/registry.ts';
  import { serveCrossRealmPreview } from '${repo}/packages/net/src/cross-realm/preview-port.ts';
  import { Writable, pipeline } from '${repo}/packages/io/src/index.ts';
  const serving = new Map();
  registry.onRegistryChange((port, action) => {
    serving.get(port)?.();
    serving.delete(port);
    if (action === 'register')
      serving.set(port, serveCrossRealmPreview(port, (r) => registry.dispatchToPort(port, r)));
  });
  export const lib = {
    http,
    net: { createServer },
    stream: { Writable, pipeline },
    // Two processes that listen on 0 may draw one port: rifty's are the realm's.
    port: (place) => 20_000 + place,
    // Node 24.16 grants a dead thread's lock only at the next lock request, of any name.
    afterDeath: () => navigator.locks.request('next', () => {}),
    held: () => registry.portsHoldLoop?.() ?? false,
  };
`;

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
    await build({
      stdin: {
        contents: `import { lib } from 'lib'; import { isMainThread } from 'node:worker_threads'; import { servePart } from './server-close-matrix.part.ts'; import { runRealm } from './server-close-matrix.realm.ts'; isMainThread ? servePart() : runRealm(lib);`,
        resolveDir: here,
        loader: 'ts',
      },
      plugins: [
        {
          name: 'lib',
          setup(b) {
            b.onResolve({ filter: /^lib$/ }, () => ({ path: 'lib', namespace: 'lib' }));
            b.onLoad({ filter: /.*/, namespace: 'lib' }, () => ({
              contents: repo ? riftyLib(repo) : NODE_LIB,
              resolveDir: here,
              loader: 'ts',
            }));
          },
        },
      ],
      outfile: entry,
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node24',
      keepNames: true,
      logLevel: 'error',
      banner: {
        js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url);",
      },
    });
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
      parts.map((part) => runPart(entry, { cells: part, places, node: repo === undefined })),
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
