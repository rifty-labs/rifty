/**
 * In a Worker that runs programs the global has Node's names only (ADR-0703): a browser's name rifty's
 * own code reads off it is a silent `undefined`. In every source of the Workbench's worker graphs a name
 * `KEPT` (guest-realm.ts) lacks is read through `browserGlobals()`, but for those of `ON_PURPOSE`.
 * Limits: `globalThis[name]`, `name in globalThis`, a global handed on under another name.
 */
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import {
  NO_COI_WORKER_ENTRIES,
  WORKBENCH_WORKER_ENTRIES,
  buildWorkbenchWorkerGraph,
} from '../publishing/build-workbench-assets.mjs';
import { ONE_FILE_WORKER_ENTRIES, inlinedEntry } from '../publishing/inline-worker-entry.mjs';

const BOOT = 'the Worker starts: the names go later';
const PAGE = 'runs in a page';
const PROGRAMS = 'a program assigns or reads it';
export const ON_PURPOSE = {
  'packages/io/src/tab-memory.ts crossOriginIsolated': PAGE,
  'packages/runtime-js/src/host.ts Worker': PAGE,
  'packages/runtime-js/src/host.ts location': PAGE,
  'packages/runtime-js/src/builtins/worker_threads.ts onmessage': PROGRAMS,
  'packages/runtime-js/src/runtime-program.ts __riftyImport': PROGRAMS,
  'packages/runtime-js/src/runtime-program.ts require': PROGRAMS,
  'packages/runtime-js/src/runtime-worker-boot.ts addEventListener': BOOT,
  'packages/runtime-js/src/runtime-worker-boot.ts close': BOOT,
  'packages/runtime-js/src/runtime-worker-boot.ts name': BOOT,
  'packages/runtime-js/src/runtime-worker-boot.ts postMessage': BOOT,
  'packages/vfs/src/boot.ts FileSystemFileHandle': BOOT,
  'packages/vfs/src/opfs-sync.ts FileSystemFileHandle': BOOT,
  'packages/vfs/src/opfs-sync.ts importScripts': BOOT,
  'packages/workbench/src/workers/no-coi-owner-close.ts close': BOOT,
  'packages/workbench/src/workers/no-coi-owner-core.ts addEventListener': BOOT,
  'packages/workbench/src/workers/no-coi-owner-core.ts postMessage': BOOT,
  'packages/workbench/src/workers/no-coi-owner-stop.ts postMessage': BOOT,
  'packages/workbench/src/workers/no-coi-worker.ts name': BOOT,
  'packages/workbench/src/workers/no-coi-worker.ts reportError': BOOT,
};

/** `file name` → its lines; `sources` replaces files' text (repo-relative path → text), for the rows. */
export async function browserNames({ sources = {} } = {}) {
  const guest = readFileSync('packages/runtime-js/src/internal/guest-realm.ts', 'utf8');
  // No Worker has the last three's meaning: a test for a page, and the global itself.
  const kept = new Set(/const KEPT = `([^`]+)`/u.exec(guest)[1].trim().split(/\s+/u));
  for (const name of ['document', 'window', 'self']) kept.add(name);
  const outdir = resolve('packages/workbench/dist/assets');
  const graphs = await Promise.all(
    [NO_COI_WORKER_ENTRIES, WORKBENCH_WORKER_ENTRIES].map((entries) =>
      buildWorkbenchWorkerGraph({ outdir, entries }),
    ),
  );
  const inputs = graphs.flatMap(({ workerResult }) => Object.keys(workerResult.metafile.inputs));
  // What a Worker entry built as one file inlines is read by the plugin's own build, not the graph's.
  for (const entry of ONE_FILE_WORKER_ENTRIES)
    for (const file of (await inlinedEntry(resolve(entry))).watchFiles)
      inputs.push(relative(resolve('.'), file));
  const files = [...new Set(inputs)].filter((file) => /^packages\/.*\/src\/.*\.ts$/u.test(file));

  const { config } = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, resolve('.'));
  const host = ts.createCompilerHost(options);
  const replaced = new Map(Object.entries(sources).map(([file, text]) => [resolve(file), text]));
  const { readFile } = host;
  host.readFile = (path) => replaced.get(path) ?? readFile(path);
  const program = ts.createProgram([...files.map((file) => resolve(file))], options, host);
  const checker = program.getTypeChecker();

  const isAmbient = (it) => (ts.getCombinedModifierFlags(it) & ts.ModifierFlags.Ambient) !== 0;
  /** A value a library declares; a type often has the same name. */
  const isLibrarys = (node, isDeclared = (it) => it.getSourceFile().isDeclarationFile) => {
    const at = checker.getSymbolAtLocation(node)?.declarations ?? [];
    const isValue = (it) => ts.isVariableDeclaration(it) || ts.isFunctionDeclaration(it);
    return at.every(isDeclared) && at.some(isValue);
  };
  const isGlobal = (node) => {
    let it = node;
    while (ts.isParenthesizedExpression(it) || ts.isAsExpression(it)) it = it.expression;
    if (!ts.isIdentifier(it)) return false;
    // A Worker's file declares its own `self`; another's may be a `this`.
    return (
      it.text === 'globalThis' ||
      (it.text === 'self' && (isLibrarys(it) || isLibrarys(it, isAmbient)))
    );
  };
  const found = new Map();
  for (const file of files) {
    const source = program.getSourceFile(resolve(file));
    const visit = (node) => {
      if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isImportDeclaration(node))
        return;
      if (ts.isIdentifier(node) && !kept.has(node.text)) {
        const { parent } = node;
        const isMember = ts.isPropertyAccessExpression(parent) && parent.name === node;
        const isTaken =
          ts.isBindingElement(parent) && (parent.propertyName ?? parent.name) === node;
        const from = isMember ? parent.expression : isTaken && parent.parent.parent.initializer;
        if (from ? isGlobal(from) : isLibrarys(node)) {
          const at = `${file} ${node.text}`;
          const { line } = source.getLineAndCharacterOfPosition(node.getStart());
          found.set(at, [...(found.get(at) ?? []), line + 1]);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const found = await browserNames();
  const wrong = [...found].filter(([at]) => !ON_PURPOSE[at]);
  const gone = Object.keys(ON_PURPOSE).filter((at) => !found.has(at));
  for (const [at, lines] of wrong)
    console.error(
      `${at.replace(' ', `:${lines.join(',')} `)}: undefined where a program runs; read it off browserGlobals() (@riftydev/io)`,
    );
  for (const at of gone) console.error(`${at}: nothing reads it; take it out of ON_PURPOSE`);
  if (wrong.length + gone.length > 0) process.exit(1);
  console.log("Workbench worker graphs: the browser's names are read off browserGlobals()");
}
