/**
 * io's root in the Workbench's worker graphs, built from sources in memory (ADR-0620):
 * - what only runs a program (`PROGRAM_ONLY`: Node's stream stack, Node's builtin export names, the
 *   absence groups) is not in the no-COI owner's start graph, the static closure of
 *   `NO_COI_START_ENTRIES`;
 * - in the no-COI and the COI graph, an entry or `import()` target whose static closure takes no
 *   stream value from io imports none of it from the root: a bundler would split io there, one more
 *   file per stage.
 * Either way the fix is `@riftydev/io/internal/primitives`; the names and absences only the root has,
 * so they go where what runs a program takes a stream. Browser lanes prove the start set on the
 * served graph (set spec, packed proof); this reds in the static stage, before them.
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
const PRIMITIVES = 'packages/io/src/primitives.ts';
const NAMES_AND_ABSENCES = [
  'packages/io/src/generated/node-builtin-exports.ts',
  'packages/io/src/absent-builtins.ts',
];
/** io's modules only what runs a program uses; the root re-exports them, `primitives.ts` does not. */
const PROGRAM_ONLY = ['packages/io/src/streams/host.ts', ...NAMES_AND_ABSENCES];
const SPECIFIER = /\b(import|export)\s+(type\s+)?([^;]*?)\s*from\s*['"]@riftydev\/io['"]/gu;

/** The root's exports less primitives', the names table's and the absences': its stream stack. */
async function streamNames() {
  const { outputs } = (
    await build({
      entryPoints: [ROOT, PRIMITIVES, ...NAMES_AND_ABSENCES],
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
  const others = new Set([PRIMITIVES, ...NAMES_AND_ABSENCES].flatMap(exports));
  return new Set(exports(ROOT).filter((name) => !others.has(name)));
}

/**
 * `{ startGraph, splitsIo }`, each `[]` or files: start-graph files that bring `PROGRAM_ONLY` (root
 * importers, else its modules' own importers); root importers in a closure that takes no stream value.
 * `sources` replaces files' text (repo-relative path → text), for the rows.
 */
export async function noCoiIoRootImporters({ sources = {} } = {}) {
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
  const viaRoot = importersOf(start, ROOT);
  const reached = PROGRAM_ONLY.filter((file) => start.has(file));
  const startGraph =
    reached.length === 0
      ? []
      : [
          ...new Set(
            viaRoot.length > 0
              ? viaRoot
              : reached
                  .flatMap((file) => importersOf(start, file))
                  .filter((file) => !PROGRAM_ONLY.includes(file)),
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
  const { startGraph, splitsIo } = await noCoiIoRootImporters();
  const list = (files) => files.map((file) => `  ${file}`).join('\n');
  if (startGraph.length > 0)
    console.error(
      `What only runs a program (io's ${PROGRAM_ONLY.join(', ')}) is in the no-COI owner's start graph (ADR-0620). These files bring it there; use none of it before a program runs, and take io's other exports from \`@riftydev/io/internal/primitives\`, which must not re-export it:\n${list(startGraph)}`,
    );
  if (splitsIo.length > 0)
    console.error(
      `These files import the root \`@riftydev/io\` where nothing beside them takes a stream value from it, so bundlers split io into one more file per stage (ADR-0620); import \`@riftydev/io/internal/primitives\` instead (Node's builtin export names and the absences only the root has: take them where a stream is taken):\n${list(splitsIo)}`,
    );
  if (startGraph.length + splitsIo.length > 0) process.exit(1);
  console.log(
    'Workbench worker graphs: no stream stack, builtin names or absences at no-COI start, io in one file per stage',
  );
}
