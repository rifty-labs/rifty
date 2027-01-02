/**
 * io in the Workbench's worker graphs, built from sources in memory (ADR-0620):
 * - the no-COI owner's start graph, the static closure of `NO_COI_START_ENTRIES`, reaches no io module
 *   but `NO_COI_START_IO` (`@riftydev/io/internal/primitives` and what it re-exports, and
 *   `internal/install-record`): `EventEmitter`,
 *   `Buffer`, primordials, Node's streams and the rest come with what runs a program;
 * - in the no-COI and the COI graph, an entry or `import()` target whose static closure takes no
 *   stream value from io imports none of it from the root: a bundler would split io there, one more
 *   file per stage.
 * Browser lanes prove the start set on the served graph (set spec, packed proof); this reds in the
 * static stage, before them.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import {
  NO_COI_START_ENTRIES,
  NO_COI_WORKER_ENTRIES,
  WORKBENCH_WORKER_ENTRIES,
  buildWorkbenchWorkerGraph,
} from '../publishing/build-workbench-assets.mjs';

const ROOT = 'packages/io/src/index.ts';
const STREAMS = 'packages/io/src/streams/host.ts';
/** The io modules the no-COI owner's start graph may reach, each in the start set. */
export const NO_COI_START_IO = Object.freeze([
  'packages/io/src/primitives.ts',
  'packages/io/src/realm-record.ts',
  'packages/io/src/browser-globals.ts',
  'packages/io/src/errors.ts',
  'packages/io/src/buffer-limits.ts',
  'packages/io/src/process-exit.ts',
  'packages/io/src/signals.ts',
  'packages/io/src/host-broadcast-channel.ts',
  'packages/io/src/guest-max-cpus.ts',
  'packages/io/src/page-memory.ts',
  'packages/io/src/tab-memory.ts',
  'packages/io/src/port-table.ts',
  'packages/io/src/host-fetch.ts',
  'packages/io/src/util/cpu-time.ts',
  'packages/io/src/preview-protocol.ts',
  'packages/io/src/loopback-host.ts',
  'packages/io/src/install-record-name.ts',
]);
const SPECIFIER = /\b(import|export)\s+(type\s+)?([^;]*?)\s*from\s*['"]@riftydev\/io['"]/gu;

/** The values the root exports from its stream stack. */
async function streamNames() {
  const { outputs } = (
    await build({
      entryPoints: [ROOT, STREAMS],
      bundle: true,
      format: 'esm',
      outdir: 'out',
      write: false,
      metafile: true,
      logLevel: 'silent',
      external: ['node:*'],
    })
  ).metafile;
  const exports = (entry) => Object.values(outputs).find((o) => o.entryPoint === entry).exports;
  const root = new Set(exports(ROOT));
  return new Set(exports(STREAMS).filter((name) => root.has(name)));
}

/**
 * `{ startGraph, splitsIo }`, each `[]` or files: start-graph files that bring io past
 * `NO_COI_START_IO` (root importers, else those io modules' own importers); root importers in a
 * closure that takes no stream value. `sources` replaces files' text (repo-relative path → text), for
 * the rows.
 */
export async function noCoiStartIo({ sources = {} } = {}) {
  const override = {
    name: 'sources',
    setup(b) {
      b.onLoad({ filter: /\.[cm]?[jt]s$/ }, ({ path }) => {
        const text = sources[path.slice(resolve('.').length + 1)];
        return text === undefined ? undefined : { contents: text, loader: 'ts' };
      });
    },
  };
  const graph = (entries) =>
    buildWorkbenchWorkerGraph({
      outdir: resolve('packages/workbench/dist/assets'),
      entries,
      plugins: [override],
    }).then(({ workerResult }) => workerResult.metafile);
  const [streams, noCoi, coi] = await Promise.all([
    streamNames(),
    graph(NO_COI_WORKER_ENTRIES),
    graph(WORKBENCH_WORKER_ENTRIES),
  ]);
  // A namespace or `export *` takes every name, streams included.
  const takesStreams = (file) =>
    [...(sources[file] ?? readFileSync(file, 'utf8')).matchAll(SPECIFIER)].some(
      ([, , type, list]) =>
        !type &&
        (!list.startsWith('{') ||
          list
            .slice(1, -1)
            .split(',')
            .map((item) => item.trim())
            .some((item) => !item.startsWith('type ') && streams.has(item.split(/\s+as\s+/u)[0]))),
    );
  const walk = ({ inputs }) => {
    const statics = (file) =>
      inputs[file].imports.filter((edge) => edge.kind === 'import-statement' && !edge.external);
    const closure = (entries) => {
      const reached = new Set();
      const pending = [...entries];
      while (pending.length > 0) {
        const file = pending.pop();
        if (reached.has(file) || !inputs[file]) continue;
        reached.add(file);
        for (const edge of statics(file)) pending.push(edge.path);
      }
      return reached;
    };
    const importersOf = (files, target) =>
      [...files].filter((file) => statics(file).some((edge) => edge.path === target));
    return { closure, importersOf };
  };

  const { closure, importersOf } = walk(noCoi);
  const start = closure(
    NO_COI_START_ENTRIES.map((name) => `packages/workbench/src/workers/${name}.ts`),
  );
  const past = [...start].filter(
    (file) => file.startsWith('packages/io/') && !NO_COI_START_IO.includes(file),
  );
  const viaRoot = importersOf(start, ROOT);
  const startGraph =
    past.length === 0
      ? []
      : [
          ...new Set(
            viaRoot.length > 0
              ? viaRoot
              : past
                  .flatMap((file) => importersOf(start, file))
                  .filter((file) => !past.includes(file)),
          ),
        ].sort();

  const splitsIo = new Set();
  for (const metafile of [noCoi, coi]) {
    const { closure, importersOf } = walk(metafile);
    for (const entry of new Set(
      Object.values(metafile.outputs).flatMap((o) => o.entryPoint ?? []),
    )) {
      const importers = importersOf(closure([entry]), ROOT);
      if (!importers.some(takesStreams)) for (const file of importers) splitsIo.add(file);
    }
  }
  return { startGraph, splitsIo: [...splitsIo].sort() };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { startGraph, splitsIo } = await noCoiStartIo();
  const list = (files) => files.map((file) => `  ${file}`).join('\n');
  if (startGraph.length > 0)
    console.error(
      `These files bring io past NO_COI_START_IO into the no-COI owner's start graph, so before ready (ADR-0620). Take what is there from \`@riftydev/io/internal/primitives\`; the rest of io (EventEmitter, Buffer, primordials, streams, …) only the root has, loaded with what runs a program. To have one before ready anyway, re-export it from packages/io/src/primitives.ts and list its modules in NO_COI_START_IO (tools/checks/no-coi-start-io.mjs): they are then in the start set (from sources, min: Buffer +23 KB, EventEmitter +41 KB, primordials +9 KB):\n${list(startGraph)}`,
    );
  if (splitsIo.length > 0)
    console.error(
      `These files import the root \`@riftydev/io\` where nothing beside them takes a stream value from it, so bundlers split io into one more file per stage (ADR-0620). Take from \`@riftydev/io/internal/primitives\` what it has; the rest only the root has: take it where what runs a program takes a stream:\n${list(splitsIo)}`,
    );
  if (startGraph.length + splitsIo.length > 0) process.exit(1);
  console.log(
    "Workbench worker graphs: the no-COI owner's start graph reaches only NO_COI_START_IO of io, io in one file per stage",
  );
}
