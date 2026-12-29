import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import allocMaxLengthCase from '../../../tools/node-parity-runner/cases/buffer/alloc-max-length.case.ts';
import legacyConstructorNodeModulesCase from '../../../tools/node-parity-runner/cases/buffer/legacy-constructor-node-modules.case.ts';
import legacyConstructorCase from '../../../tools/node-parity-runner/cases/buffer/legacy-constructor.case.ts';
import moduleExportListEsmCase from '../../../tools/node-parity-runner/cases/buffer/module-export-list-esm.case.ts';
import moduleExportListCase from '../../../tools/node-parity-runner/cases/buffer/module-export-list.case.ts';
import poolSlicesCase from '../../../tools/node-parity-runner/cases/buffer/pool-slices.case.ts';
import poolSpentByModulesCase from '../../../tools/node-parity-runner/cases/buffer/pool-spent-by-modules.case.ts';
import sliceViewCase from '../../../tools/node-parity-runner/cases/buffer/slice-view.case.ts';
import transcodeCase from '../../../tools/node-parity-runner/cases/buffer/transcode.case.ts';
import { domainProgram } from '../../../tools/node-parity-runner/cases/domain/domain-programs.ts';
import domainRejectionsCase from '../../../tools/node-parity-runner/cases/domain/rejections.case.ts';
import addAbortListenerCase from '../../../tools/node-parity-runner/cases/events/add-abort-listener.case.ts';
import onceSignalCase from '../../../tools/node-parity-runner/cases/events/once-signal.case.ts';
import asyncWriteBufferMomentCase from '../../../tools/node-parity-runner/cases/fs/async-write-buffer-moment.case.ts';
import {
  cpIdentity,
  cpIdentityNode,
  cpOtherProcess,
  cpOtherProcessNode,
  cpReplacedFd,
  cpReplacedFdNode,
} from '../../../tools/node-parity-runner/cases/fs/cp-replaced-fd-program.ts';
import cpReplacesFileCase from '../../../tools/node-parity-runner/cases/fs/cp-replaces-file.case.ts';
import fdAppendPositionalWriteCase from '../../../tools/node-parity-runner/cases/fs/fd-append-positional-write.case.ts';
import fdPositionValuesCase from '../../../tools/node-parity-runner/cases/fs/fd-position-values.case.ts';
import fdWriteOffsetFormsCase from '../../../tools/node-parity-runner/cases/fs/fd-write-offset-forms.case.ts';
import fdWriteZeroLengthCase from '../../../tools/node-parity-runner/cases/fs/fd-write-zero-length.case.ts';
import {
  FILE_SIGNAL_EXIT_CHILD,
  FILE_SIGNAL_EXIT_LISTENER,
  FILE_SIGNAL_EXIT_NODE,
  FILE_SIGNAL_EXIT_PARENT,
} from '../../../tools/node-parity-runner/cases/fs/file-signal-exit-program.ts';
import {
  type Invariant,
  tooLate,
} from '../../../tools/node-parity-runner/cases/fs/file-signal-too-late-program.ts';
import fileSignalCase from '../../../tools/node-parity-runner/cases/fs/file-signal.case.ts';
import {
  hostSignalProxy,
  hostSignalProxyNode,
} from '../../../tools/node-parity-runner/cases/fs/host-signal-proxy-program.ts';
import linkDirectPnpmLayoutCase from '../../../tools/node-parity-runner/cases/fs/link-direct-pnpm-layout.case.ts';
import { noSignalAlteredGlobals } from '../../../tools/node-parity-runner/cases/fs/no-signal-altered-globals-program.ts';
import { NO_SIGNAL_STACKS_PROGRAM } from '../../../tools/node-parity-runner/cases/fs/no-signal-stacks-program.ts';
import openFlagsSyncCase from '../../../tools/node-parity-runner/cases/fs/open-flags-sync.case.ts';
import readStreamChunkOwnershipCase from '../../../tools/node-parity-runner/cases/fs/read-stream-chunk-ownership.case.ts';
import readWriteBufferPoolCase from '../../../tools/node-parity-runner/cases/fs/read-write-buffer-pool.case.ts';
import { signalChildDirectory } from '../../../tools/node-parity-runner/cases/fs/signal-child-directory-program.ts';
import statsFunctionCase from '../../../tools/node-parity-runner/cases/fs/stats-function.case.ts';
import storeBytesNotSharedCase from '../../../tools/node-parity-runner/cases/fs/store-bytes-not-shared.case.ts';
import writeArrayBufferViewKindsCase from '../../../tools/node-parity-runner/cases/fs/write-array-buffer-view-kinds.case.ts';
import writeDataKindsCase from '../../../tools/node-parity-runner/cases/fs/write-data-kinds.case.ts';
import writeReadBufferOwnershipCase from '../../../tools/node-parity-runner/cases/fs/write-read-buffer-ownership.case.ts';
import writeSharedArrayBufferOwnershipCase from '../../../tools/node-parity-runner/cases/fs/write-shared-array-buffer-ownership.case.ts';
import writeViewBytesIntrinsicsCase from '../../../tools/node-parity-runner/cases/fs/write-view-bytes-intrinsics.case.ts';
import connectionCloseBesideTimersCase from '../../../tools/node-parity-runner/cases/http/connection-close-beside-timers.case.ts';
import connectionCloseOrderCase from '../../../tools/node-parity-runner/cases/http/connection-close-order.case.ts';
import serverOnAPathCase from '../../../tools/node-parity-runner/cases/http/server-on-a-path.case.ts';
import serverOwnConnectionCase from '../../../tools/node-parity-runner/cases/http/server-own-connection.case.ts';
import importBindingAsiCase from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-asi.case.ts';
import {
  axisCover,
  corpusFiles,
} from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-corpus-files.ts';
import { CORPUS as IMPORT_BINDING_CORPUS } from '../../../tools/node-parity-runner/cases/modules/esm-import-binding-corpus.ts';
import esmStackPositionsCase from '../../../tools/node-parity-runner/cases/modules/esm-stack-positions.case.ts';
import esmStackReadersCase from '../../../tools/node-parity-runner/cases/modules/esm-stack-readers.case.ts';
import thenExportCase from '../../../tools/node-parity-runner/cases/modules/esm-then-export.case.ts';
import {
  TLA_DECLARATION_END_ENTRY,
  TLA_DECLARATION_END_FILES,
} from '../../../tools/node-parity-runner/cases/modules/esm-tla-declaration-end-programs.ts';
import functionIdentityCjsCase from '../../../tools/node-parity-runner/cases/modules/function-identity-across-modules-cjs.case.ts';
import functionIdentityEsmCase from '../../../tools/node-parity-runner/cases/modules/function-identity-across-modules-esm.case.ts';
import functionImportBaseCase from '../../../tools/node-parity-runner/cases/modules/function-import-base-across-modules.case.ts';
import {
  MODULE_INTERCEPTION_CLEAN_FILES,
  MODULE_INTERCEPTION_FILES,
  MODULE_WRAPPER_FILES,
  REGISTER_HOOKS_FILES,
} from '../../../tools/node-parity-runner/cases/modules/loader-gap-programs.ts';
import {
  MODULE_REGISTER_FILES,
  URL_INSTANCE_FILES,
  WASM_IMPORT_FILES,
} from '../../../tools/node-parity-runner/cases/modules/loader-gap-programs.ts';
import packageSelfImportCase from '../../../tools/node-parity-runner/cases/modules/package-self-import.case.ts';
import endThenCloseCase from '../../../tools/node-parity-runner/cases/net/end-then-close.case.ts';
import endThenResetCase from '../../../tools/node-parity-runner/cases/net/end-then-reset.case.ts';
import rawCloseOrderCase from '../../../tools/node-parity-runner/cases/net/raw-close-order.case.ts';
import {
  REFUSED,
  REFUSED_FILES,
} from '../../../tools/node-parity-runner/cases/test/refused-programs.ts';
import {
  RUN_FILES,
  RUN_FILES_IN_PROCESSES,
  commandPrograms,
} from '../../../tools/node-parity-runner/cases/test/run-files-programs.ts';
import {
  SNAPSHOTS_IN_PROCESSES,
  SNAPSHOT_FILES,
} from '../../../tools/node-parity-runner/cases/test/snapshots-programs.ts';
import { timeoutPrograms } from '../../../tools/node-parity-runner/cases/timers/timeout-programs.ts';
import utilAbortedCase from '../../../tools/node-parity-runner/cases/util/aborted.case.ts';
import inspectDateCase from '../../../tools/node-parity-runner/cases/util/inspect-date.case.ts';
import isNativeErrorCase from '../../../tools/node-parity-runner/cases/util/types-is-native-error.case.ts';
import isProxyCase from '../../../tools/node-parity-runner/cases/util/types-is-proxy.case.ts';
import { abortSignalTimeoutPrograms } from './abort-signal-timeout-programs.ts';
import { connectionCloseThenEndPrograms } from './connection-close-programs.ts';
import { domExceptionPrograms } from './dom-exception-programs.ts';
import {
  abortSignalByPrototypeProgram,
  abortSignalThroughProxyProgram,
  eventTargetThroughProxyProgram,
} from './event-target-programs.ts';
import { exitOutputSealInvariants, exitOutputSealPrograms } from './exit-output-seal-programs.ts';
import { fatalReportCoiPrograms, fatalReportPrograms } from './fatal-report-programs.ts';
import { fsIoTurnPrograms } from './fs-io-turn-programs.ts';
import {
  nextTickCoiNodeFilePrograms,
  nextTickNodeFilePrograms,
} from './next-tick-order-programs.ts';
import { openFileCoiPrograms, openFilePrograms } from './open-file-programs.ts';
import { signalListenerPrograms, upgradeListenerPrograms } from './own-listener-programs.ts';
import { portBetweenThreadsPrograms } from './port-between-threads-programs.ts';
import { portLogPrograms } from './port-log-programs.ts';
import {
  activeChildProgram,
  activeResourcesProgram,
  activeSocketProgram,
  environmentDataProgram,
  eventLoopUtilizationProgram,
} from './rare-member-programs.ts';
import { receiveMessagePrograms } from './receive-message-programs.ts';
import { rejectionContextPrograms } from './rejection-context-programs.ts';
import { sourceMapPrograms } from './source-map-programs.ts';
import { uncaughtContextPrograms } from './uncaught-context-programs.ts';
import { unsettledTlaPrograms } from './unsettled-tla-programs.ts';
import { workerDataPrograms } from './worker-data-programs.ts';
import { workerErrorInvariants, workerErrorPrograms } from './worker-error-programs.ts';
import { workerExitTerminatePrograms } from './worker-exit-terminate-programs.ts';
import { workerPostMessagePrograms } from './worker-post-message-programs.ts';
import { workerSyncWaitPrograms } from './worker-sync-wait-programs.ts';
import { workerTerminateCutPrograms } from './worker-terminate-cut-programs.ts';
import { workerThreadFdPrograms } from './worker-thread-fd-programs.ts';
import { workerThreadHostPrograms } from './worker-thread-host-programs.ts';
import { workerTransferListPrograms } from './worker-transfer-list-programs.ts';

// ADR-0571: `node <file>` programs run verbatim in live Node
// (temp dir) and in rifty (`<root>` = the project root). Three surfaces: what
// the entry and its dependencies see (entry semantics), what a fatal error
// writes to stderr with which status (fatal diagnostics), and builtin rows the
// in-process parity runner cannot see on a browser host (`builtinPrograms`).

interface NodeFileProgramBase {
  readonly name: string;
  /** Root-relative files, written to the oracle temp dir and to the rifty project root. */
  readonly files: Readonly<Record<string, string>>;
  /** Argv after `node`; the rifty line is `node <argv joined by spaces>`. */
  readonly argv: readonly string[];
  /** The rifty line after `node` when argv needs shell quoting (`-e "…"`). */
  readonly line?: string;
  /**
   * A root-relative file the program writes, read back after the run (oracle and rifty alike) and
   * appended to stdout as `witness=<content|absent>`: shows work that ran after the last print.
   */
  readonly witness?: string;
  /** A declared divergence, its owner in the function's module: the oracle's stdout as rifty's must be. */
  readonly nodeDeclared?: (nodeStdout: string) => string;
}

/** What a pinned row says of Node: its recorded line, the invariant of its race, or nothing. */
type NodeSide =
  | {
      /** Live Node's stdout as recorded (with the witness line): the oracle must still give it. */
      readonly nodeStdout?: string;
      readonly nodeInvariant?: never;
    }
  | {
      /**
       * Node's output races here: the live oracle's stdout and rifty's keep this invariant (every
       * measured Node run did; its text — data, it reaches the page — its check in
       * `nodeFileInvariants`); no «differs from Node» (Node may give rifty's line); the pin stays.
       */
      readonly nodeInvariant: string;
      readonly nodeStdout?: never;
    };

export type NodeFileProgram = NodeFileProgramBase & NodeSide;

/** stdout with the witness line a program with `witness` carries. */
export function withWitness(stdout: string, witness: string | null | undefined): string {
  return witness === undefined ? stdout : `${stdout}witness=${witness ?? 'absent'}\n`;
}

const ENTRY_FACTS = `const dep = require('./lib/dep');
const facts = {
  isMain: require.main === module,
  mainId: require.main && require.main.id,
  mainFilename: require.main && require.main.filename,
  mainModule: process.mainModule === module,
  moduleId: module.id,
  filename: module.filename,
  __filename,
  __dirname,
  path: module.path,
  loaded: module.loaded,
  parent: String(module.parent),
  children: module.children.map((child) => child.id),
  argv: process.argv.slice(1),
  cacheHasSelf: require.cache[__filename] === module,
  cacheKeys: Object.keys(require.cache),
  thisIsExports: this === module.exports,
  wrapperArguments: arguments.length,
  resolved: require.resolve('./lib/dep'),
  firstPath: module.paths[0],
  dep,
};
console.log(JSON.stringify(facts, null, 1));
setImmediate(() => console.log(JSON.stringify({ loadedAfterEntry: module.loaded })));
`;

const DEP_FACTS = `module.exports = {
  isMain: require.main === module,
  id: module.id,
  parentId: module.parent && module.parent.id,
  mainId: require.main && require.main.id,
  mainIsCachedEntry: require.main === require.cache[require.main && require.main.filename],
  leaf: require('./sub/leaf').where,
};
`;

const LEAF = 'exports.where = [__filename.slice(__dirname.length), require.main === module];\n';

/** Sources whose meaning depends on the start of the file; `forms.js` requires each. */
const FIRST_LINE_FORMS: Readonly<Record<string, string>> = {
  'forms.js': `const out = {};
for (const name of ['ws', 'cmt', 'mlcmt', 'line2', 'open', 'bang', 'bom', 'strict', 'strict-cmt', 'late', 'bang-ws', 'bom-bang', 'midline']) {
  globalThis.ran = false;
  try {
    out[name] = require('./first/' + name).v;
  } catch (e) {
    out[name] = 'refused' + (globalThis.ran ? ' (ran)' : '');
  }
}
module.exports = JSON.stringify(out);
`,
  'first/ws.js': '   --> legacy\nexports.v = "ws";\n',
  'first/cmt.js': '/* a */ --> legacy\nexports.v = "cmt";\n',
  'first/mlcmt.js': '/* a\n */ --> legacy\nexports.v = "mlcmt";\n',
  'first/line2.js': 'exports.v = "line2";\n--> legacy\n',
  'first/open.js': '<!-- legacy\nexports.v = "open" <!-- trailing\n;\n',
  'first/bang.js': '#!/usr/bin/env node\nexports.v = "bang";\n',
  'first/bom.js': '\uFEFFexports.v = "bom";\n',
  'first/strict.js': '"use strict";\nexports.v = (function () { return this; })() === undefined;\n',
  'first/strict-cmt.js':
    '/* c */ "use strict";\nexports.v = (function () { return this; })() === undefined;\n',
  'first/late.js':
    'var a;\n"use strict";\nexports.v = (function () { return this; })() === undefined;\n',
  'first/bang-ws.js': ' #!/usr/bin/env node\nglobalThis.ran = true;\n',
  'first/bom-bang.js': '\uFEFF#!/usr/bin/env node\nglobalThis.ran = true;\n',
  'first/midline.js': 'globalThis.ran = true;\nx = 1 --> 0;\n',
};

const entryFiles = {
  'lib/dep.js': DEP_FACTS,
  'lib/sub/leaf.js': LEAF,
};

/** Entry semantics: one program per entry spelling, printing what Node exposes. */
const importBindingSample = corpusFiles(axisCover(IMPORT_BINDING_CORPUS));

export const entryPrograms: readonly NodeFileProgram[] = [
  {
    name: 'register-hooks',
    files: REGISTER_HOOKS_FILES,
    argv: ['main.mjs'],
  },
  {
    name: 'module-interception',
    files: MODULE_INTERCEPTION_FILES,
    argv: ['app.js'],
  },
  { name: 'module-wrapper', files: MODULE_WRAPPER_FILES, argv: ['main.js'] },
  // A main that a replaced `_load` starts, or none: its error, then ticks, then promise jobs.
  ...['return _load.apply(this, arguments)', "throw new Error('refused')"].map((body, i) => ({
    name: `module-interception-main-throws${i === 0 ? '' : '-in-load'}`,
    files: {
      'wrap.js': `const M = require('module'), { _load } = M;
process.on('uncaughtException', (e) => console.log('heard', e.message));
process.nextTick(() => console.log('preload tick'));
M._load = function () { ${body}; };
`,
      'main.js': `process.nextTick(() => console.log('tick'));
queueMicrotask(() => console.log('microtask'));
throw new Error('failed');
`,
    },
    argv: ['-r', './wrap.js', 'main.js'],
  })),
  {
    name: 'module-interception-clean',
    files: MODULE_INTERCEPTION_CLEAN_FILES,
    argv: ['main.js'],
  },
  {
    name: 'entry-facts',
    files: { 'entry.js': ENTRY_FACTS, ...entryFiles },
    argv: ['entry.js', 'a', 'b'],
  },
  {
    name: 'entry-facts-extensionless',
    files: { 'entry.js': ENTRY_FACTS, ...entryFiles },
    argv: ['./lib/../entry'],
  },
  {
    name: 'entry-main-guard',
    files: {
      'cli.js': `function main() {
  console.log('main ran', process.argv.length);
}
if (require.main === module) main();
module.exports = { main };
`,
    },
    argv: ['cli.js'],
  },
  {
    name: 'entry-directory',
    files: {
      'app/index.js':
        'console.log(JSON.stringify([require.main === module, module.id, __filename, process.argv.slice(1)]));\n',
    },
    argv: ['app'],
  },
  {
    name: 'entry-cjs-extension',
    files: {
      'tool.cjs': "console.log(require.main === module, module.id, require('./lib/x.cjs'));\n",
      'lib/x.cjs': 'module.exports = [require.main === module, module.parent.id];\n',
    },
    argv: ['tool.cjs'],
  },
  {
    name: 'entry-esm-syntax-detection',
    files: {
      'main.js':
        "import { basename } from 'node:path';\nconsole.log(basename(import.meta.filename), typeof require, import.meta.main);\n",
    },
    argv: ['main.js'],
  },
  {
    // A bin without an extension in a "type": "module" package (TypeScript 7's `bin/tsc` shape).
    name: 'entry-extensionless-module-scope',
    files: {
      'tool/package.json': '{"type":"module"}',
      'tool/cli':
        '#!/usr/bin/env node\nimport { basename } from "node:path";\nconsole.log(basename(import.meta.filename), typeof require, import.meta.main);\n',
    },
    argv: ['tool/cli'],
  },
  {
    name: 'require-cache-reload',
    files: {
      'main.js': `let first = require('./counter');
const key = require.resolve('./counter');
console.log(require.cache[key].exports === first, require.cache[key].loaded);
delete require.cache[key];
const second = require('./counter');
console.log(first.n, second.n, first === second, require.cache[key].exports === second);
`,
      'counter.js':
        'globalThis.loads = (globalThis.loads || 0) + 1;\nexports.n = globalThis.loads;\n',
    },
    argv: ['main.js'],
  },
  {
    // `unrs-resolver` (jest's resolver) without its binding: the fallback package installs it, drops
    // the still loading `index.js` from `require.cache` and requires it again.
    name: 'require-cache-reload-while-loading',
    files: {
      'main.js': `const pkg = require('pkg');
console.log(Object.keys(pkg).join(), typeof pkg.Resolver, pkg === require('pkg'));
`,
      'node_modules/pkg/package.json': '{"name":"pkg","main":"index.js"}',
      'node_modules/pkg/index.js': `let binding = null;
try {
  binding = require('@pkg/binding');
} catch (error) {
  console.log(error.code);
}
if (!binding) binding = require('fallback')(require.resolve('./package.json'));
module.exports = binding;
module.exports.Resolver = binding.Resolver;
`,
      'node_modules/fallback/package.json': '{"name":"fallback","main":"index.js"}',
      'node_modules/fallback/index.js': `const fs = require('fs');
const path = require('path');
module.exports = (manifest) => {
  const root = path.dirname(manifest);
  const target = path.join(root, 'node_modules/@pkg/binding');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), '{"name":"@pkg/binding","main":"b.js"}');
  fs.writeFileSync(path.join(target, 'b.js'), 'exports.Resolver = class Resolver {}; exports.sync = 1;');
  delete require.cache[require.resolve(root)];
  return require(root);
};
`,
    },
    argv: ['main.js'],
  },
  {
    // The wrapper must not change what a file's start means (N3 class).
    name: 'first-line-html-close',
    files: {
      'main.js': '--> legacy comment\nconsole.log("ok", require("./forms"));\n',
      ...FIRST_LINE_FORMS,
    },
    argv: ['main.js'],
  },
  {
    name: 'esm-entry-facts',
    files: {
      'main.mjs': `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
console.log(JSON.stringify({
  url: import.meta.url,
  filename: import.meta.filename,
  dirname: import.meta.dirname,
  main: import.meta.main,
  argv: process.argv.slice(1),
  cjs: require('./lib/cjs.js'),
}, null, 1));
`,
      'lib/cjs.js':
        'module.exports = { main: String(require.main), parent: String(module.parent) };\n',
    },
    argv: ['main.mjs'],
  },
  // ADR-0171 §Corrections 2026-12-07: one `Function` across modules; import() base of Function-built code.
  {
    name: 'function-identity-across-modules-cjs',
    files: { 'main.js': functionIdentityCjsCase.code, ...functionIdentityCjsCase.setup?.files },
    argv: ['main.js'],
  },
  {
    name: 'function-identity-across-modules-esm',
    files: { 'main.mjs': functionIdentityEsmCase.code, ...functionIdentityEsmCase.setup?.files },
    argv: ['main.mjs'],
  },
  {
    name: 'function-import-base-across-modules',
    files: { 'main.js': functionImportBaseCase.code, ...functionImportBaseCase.setup?.files },
    argv: ['main.js'],
  },
  // Shared-loader rows of the isolate ES module files work (ADR-0557): an imported binding after a line without `;`.
  {
    name: 'esm-import-binding-asi',
    files: { 'main.mjs': importBindingAsiCase.code, ...importBindingAsiCase.setup?.files },
    argv: ['main.mjs'],
  },
  // What an imported name means: the corpus cases holding every axis value at least once (the
  // whole corpus: parity runner and isolate host), as a .mjs entry with its import()s and by require(esm).
  {
    name: 'esm-import-binding-corpus-sample',
    files: { 'main.mjs': importBindingSample.mjsEntry, ...importBindingSample.files },
    argv: ['main.mjs'],
    nodeDeclared: importBindingSample.nodeAsMain,
  },
  {
    name: 'esm-import-binding-corpus-sample-require',
    files: { 'main.cjs': importBindingSample.cjsEntry, ...importBindingSample.files },
    argv: ['main.cjs'],
    nodeDeclared: importBindingSample.nodeAsMain,
  },
  // A top-level await ending where an export declaration ends (generated forms): marked hosts.
  {
    name: 'esm-tla-declaration-end',
    files: { 'main.mjs': TLA_DECLARATION_END_ENTRY, ...TLA_DECLARATION_END_FILES },
    argv: ['main.mjs'],
  },
  // An exported `then`: never called by a static import, once by `import()` (namespace-box.ts).
  {
    name: 'esm-then-export',
    files: { 'main.mjs': thenExportCase.code, ...thenExportCase.setup?.files },
    argv: ['main.mjs'],
  },
  {
    name: 'package-self-import',
    files: { 'main.js': packageSelfImportCase.code, ...packageSelfImportCase.setup.files },
    argv: ['main.js'],
  },
  // ADR-0683: the frames of ES modules, by `e.stack`, a guest's hook and depd's way of asking.
  {
    name: 'esm-stack-positions',
    files: { 'main.js': esmStackPositionsCase.code, ...esmStackPositionsCase.setup.files },
    argv: ['main.js'],
  },
  {
    name: 'esm-stack-readers',
    files: { 'main.js': esmStackReadersCase.code, ...esmStackReadersCase.setup.files },
    argv: ['main.js'],
    nodeDeclared: esmStackReadersCase.nodeDeclared,
  },
  // Pinned, named gaps (compat modules.md "WebAssembly module imports", "`node:module` (`Module`)").
  {
    name: 'esm-wasm-import-gap',
    files: WASM_IMPORT_FILES,
    argv: ['main.mjs'],
    nodeStdout: '\n',
  },
  {
    name: 'module-register-gap',
    files: MODULE_REGISTER_FILES,
    argv: ['main.mjs'],
    nodeStdout: 'registered\n',
  },
  {
    name: 'esm-file-url-query',
    files: URL_INSTANCE_FILES,
    argv: ['main.mjs'],
    nodeStdout: 'false 2\n',
  },
  ...unsettledTlaPrograms,
];

/**
 * Builtin rows on the browser hosts' own platform objects (`AbortSignal`, `EventTarget`) and
 * their own file stores (buffer ownership: the store behind the guest differs per host).
 */
export const builtinPrograms: readonly NodeFileProgram[] = [
  ...commandPrograms,
  ...fsIoTurnPrograms,
  ...nextTickNodeFilePrograms,
  ...openFilePrograms,
  {
    name: 'process-active-resources',
    files: { 'main.js': activeResourcesProgram },
    argv: ['main.js'],
  },
  {
    name: 'dns-result-order-option',
    files: {
      'main.js':
        "const dns = require('node:dns');\nconsole.log(dns.getDefaultResultOrder());\ndns.promises.setDefaultResultOrder('ipv6first');\nconsole.log(dns.getDefaultResultOrder());\n",
    },
    argv: ['--dns-result-order=ipv4first', 'main.js'],
  },
  ...connectionCloseThenEndPrograms,
  ...upgradeListenerPrograms,
  {
    name: 'http-connection-close-beside-timers',
    files: { 'main.js': connectionCloseBesideTimersCase.code },
    argv: ['main.js'],
  },
  {
    name: 'http-connection-close-order',
    files: { 'main.js': connectionCloseOrderCase.code },
    argv: ['main.js'],
  },
  {
    name: 'net-raw-close-order',
    files: { 'main.js': rawCloseOrderCase.code },
    argv: ['main.js'],
  },
  {
    name: 'http-server-own-connection',
    files: { 'main.js': serverOwnConnectionCase.code },
    argv: ['main.js'],
  },
  {
    name: 'http-server-on-a-path',
    files: { 'main.js': serverOnAPathCase.code },
    argv: ['main.js'],
  },
  {
    name: 'net-end-then-close',
    files: { 'main.js': endThenCloseCase.code },
    argv: ['main.js'],
  },
  {
    name: 'event-loop-utilization',
    files: { 'main.js': eventLoopUtilizationProgram },
    argv: ['main.js'],
  },
  {
    // Its own `queueMicrotask` is not locked, so without COI this realm stays for the programs below:
    // each one's domains start where the last one's end left the realm.
    name: 'domain-in-a-kept-realm',
    files: { 'main.js': 'globalThis.queueMicrotask = queueMicrotask;' },
    argv: ['main.js'],
  },
  // Not `outside.js`: its stderr is main's fatal text (process.md "Fatal error stderr bytes").
  ...Object.entries(domainRejectionsCase.setup?.files ?? {})
    .filter(([name]) => name.endsWith('.js') && name !== 'outside.js')
    .map(([name, text]) => ({
      name: `domain-rejections-${name}`,
      files: { 'main.js': text as string },
      argv: ['main.js'],
    })),
  // Seeds whose Node prints no DEP0097, which rifty never does (compat modules.md).
  ...[3, 11, 12, 13, 24, 37].map((seed) => ({
    name: `domain-random-${seed}`,
    files: { 'main.js': domainProgram(seed, 40) },
    argv: ['main.js'],
  })),
  {
    // Paths in shared memory: a page without isolation has it too, though no `SharedArrayBuffer`.
    name: 'wasi-path-in-shared-memory',
    files: {
      'main.js': `const { WASI } = require('node:wasi');
const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
const wasi = new WASI({ version: 'preview1', preopens: { '/w': __dirname } });
wasi.initialize({ exports: { memory } });
const put = (at, text) => {
  new Uint8Array(memory.buffer).set(Buffer.from(text), at);
  return text.length;
};
const { path_filestat_get: stat, path_symlink: symlink } = wasi.wasiImport;
console.log(stat(3, 0, 100, put(100, 'main.js'), 400), stat(3, 0, 100, put(100, 'absent'), 400));
console.log(symlink(200, put(200, 'main.js'), 3, 300, put(300, 'link')));
console.log(require('node:fs').readlinkSync(__dirname + '/link'));
`,
    },
    argv: ['--no-warnings', 'main.js'],
  },
  {
    name: 'fs-write-read-buffer-ownership',
    files: { 'main.js': writeReadBufferOwnershipCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-write-array-buffer-view-kinds',
    files: { 'main.js': writeArrayBufferViewKindsCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-async-write-buffer-moment',
    files: { 'main.js': asyncWriteBufferMomentCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-write-view-bytes-intrinsics',
    files: { 'main.js': writeViewBytesIntrinsicsCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-read-stream-chunk-ownership',
    files: { 'main.js': readStreamChunkOwnershipCase.code, 'o.bin': 'abc' },
    argv: ['main.js'],
  },
  {
    name: 'buffer-legacy-constructor',
    files: { 'main.js': legacyConstructorCase.code },
    argv: ['main.js'],
  },
  {
    name: 'buffer-legacy-constructor-node-modules',
    files: {
      'main.js': legacyConstructorNodeModulesCase.code,
      ...legacyConstructorNodeModulesCase.setup?.files,
    },
    argv: ['main.js'],
  },
  {
    name: 'buffer-slice-view',
    files: { 'main.js': sliceViewCase.code },
    argv: ['main.js'],
  },
  {
    name: 'buffer-pool-slices',
    files: { 'main.js': poolSlicesCase.code },
    argv: ['main.js'],
  },
  {
    name: 'buffer-pool-spent-by-modules',
    files: { 'main.js': poolSpentByModulesCase.code },
    argv: ['main.js'],
  },
  // `node:buffer`'s export list, constants, `transcode`, allocations past what Chromium's V8 holds.
  {
    name: 'buffer-module-export-list',
    files: { 'main.js': moduleExportListCase.code },
    argv: ['main.js'],
  },
  {
    name: 'buffer-module-export-list-esm',
    files: { 'main.mjs': moduleExportListEsmCase.code },
    argv: ['main.mjs'],
  },
  {
    name: 'buffer-transcode',
    files: { 'main.js': transcodeCase.code },
    argv: ['main.js'],
  },
  {
    name: 'buffer-alloc-max-length',
    files: { 'main.js': allocMaxLengthCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-read-write-buffer-pool',
    files: { 'main.js': readWriteBufferPoolCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-store-bytes-not-shared',
    files: { 'main.js': storeBytesNotSharedCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-fd-write-zero-length',
    files: { 'main.js': fdWriteZeroLengthCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-fd-position-values',
    files: { 'main.js': fdPositionValuesCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-fd-write-offset-forms',
    files: { 'main.js': fdWriteOffsetFormsCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-fd-append-positional-write',
    files: { 'main.js': fdAppendPositionalWriteCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-link-direct-pnpm-layout',
    files: { 'main.js': linkDirectPnpmLayoutCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-cp-replaces-file',
    files: { 'main.js': cpReplacesFileCase.code },
    argv: ['main.js'],
  },
  {
    // Pinned: runtime-js/fs-cp-replaced-file-identity.
    name: 'fs-cp-replaced-fd',
    files: { 'main.js': cpReplacedFd },
    argv: ['main.js'],
    nodeStdout: cpReplacedFdNode,
  },
  {
    // Pinned: runtime-js/fs-cp-replaced-file-identity.
    name: 'fs-cp-identity',
    files: { 'main.js': cpIdentity },
    argv: ['main.js'],
    nodeStdout: cpIdentityNode,
  },
  {
    name: 'fs-write-stdio-position-values',
    files: {
      'main.js': `const fs = require('node:fs');
for (const position of [undefined, null, NaN, -5, 1.5, 1n, '1'])
  fs.writeSync(1, String(position) + '\\n', position);
for (const data of ['x', '']) try { fs.writeSync(1, data, 0); } catch (e) { console.log(e.code); }
fs.write(1, 'last\\n', NaN, (e, n) => console.log(e, n));
`,
    },
    argv: ['main.js'],
  },
  {
    name: 'events-add-abort-listener',
    files: { 'main.js': addAbortListenerCase.code },
    argv: ['main.js'],
  },
  {
    // Resists an earlier `stopImmediatePropagation()` via Cs (`installAbortSignalPatch`).
    name: 'events-add-abort-listener-stop-propagation',
    files: {
      'main.js': `const { addAbortListener } = require('node:events');
const ac = new AbortController();
ac.signal.addEventListener('abort', (event) => {
  console.log('first listener: stopImmediatePropagation');
  event.stopImmediatePropagation();
});
addAbortListener(ac.signal, () => console.log('addAbortListener: ran'));
ac.signal.addEventListener('abort', () => console.log('later addEventListener: ran'));
ac.abort();
console.log('done');
`,
    },
    argv: ['main.js'],
  },
  {
    name: 'events-once-signal',
    files: { 'main.js': onceSignalCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-stats-function',
    files: { 'main.js': statsFunctionCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-open-flags-sync',
    files: { 'main.js': openFlagsSyncCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-write-data-kinds',
    files: { 'main.js': writeDataKindsCase.code },
    argv: ['main.js'],
  },
  {
    name: 'fs-file-signal',
    files: { 'main.js': fileSignalCase.code },
    argv: ['main.js'],
  },
  {
    // A call without a signal is main's under globals a program altered.
    name: 'fs-no-signal-altered-globals',
    files: { 'main.js': noSignalAlteredGlobals.code },
    argv: ['main.js'],
  },
  {
    // A directory read inside a spawned child (the child FS wire): `code` and `syscall`, without and
    // with an aborted signal — main's `syscall`, Node's outcome. The no-COI harness spawns no child
    // (no controlling Service Worker): pinned to that gap there, run in `no-coi-child-processes.spec.ts`.
    name: 'fs-signal-child-directory',
    files: {
      'main.js':
        "const { spawn } = require('node:child_process');\nconst child = spawn('node', ['child.js'], { stdio: ['ignore', 'pipe', 'pipe'] });\nlet out = '';\nchild.stdout.setEncoding('utf8').on('data', (c) => { out += c; });\nchild.stderr.resume();\nchild.on('close', (code) => console.log(out.trim() + ' | exit ' + code));\n",
      'child.js': signalChildDirectory,
    },
    argv: ['main.js'],
  },
  {
    name: 'fs-signal-host-proxy',
    files: { 'main.js': hostSignalProxy.code },
    argv: ['main.js'],
    nodeStdout: hostSignalProxyNode,
  },
  {
    // A call without a signal is main's, frame for frame (no-signal-stacks-program.ts).
    name: 'fs-no-signal-stacks',
    files: { 'main.js': NO_SIGNAL_STACKS_PROGRAM },
    argv: ['main.js'],
  },
  {
    // The process end runs each submitted call's abort check (file-signal-exit-program.ts).
    name: 'fs-signal-exit',
    files: { 'main.js': FILE_SIGNAL_EXIT_PARENT, 'child.js': FILE_SIGNAL_EXIT_CHILD },
    argv: ['main.js'],
    nodeStdout: FILE_SIGNAL_EXIT_NODE.parent,
  },
  {
    name: 'fs-signal-exit-listener',
    files: { 'main.js': FILE_SIGNAL_EXIT_LISTENER },
    argv: ['main.js'],
  },
  // Declared: an fs abort after the operation turn is too late (each pinned to rifty's line; Node's
  // line, where it holds in every measured run, as `nodeStdout`).
  ...tooLate.map((row) => ({
    name: `fs-signal-too-late-${row.name}`,
    files: { 'main.js': row.case.code },
    argv: ['main.js'],
    ...('line' in row.node
      ? { nodeStdout: row.node.line }
      : { nodeInvariant: row.node.invariant.text }),
  })),
  {
    // Declared: a browser host's `AbortSignal` default reason has the browser's message
    // (backlog runtime-js/host-abort-signal-default-reason-message).
    name: 'abort-signal-default-reason',
    files: {
      'main.js': `const ac = new AbortController();
ac.abort();
console.log(AbortSignal.abort().reason.message + ' | ' + ac.signal.reason.message);
`,
    },
    argv: ['main.js'],
  },
  {
    // `events.once`'s abort listener resists `stopImmediatePropagation()` via Cs.
    name: 'events-once-signal-stop-propagation',
    files: {
      'main.js': `const { EventEmitter, once } = require('node:events');
const ee = new EventEmitter();
const ac = new AbortController();
ac.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
once(ee, 'x', { signal: ac.signal }).then(
  (args) => console.log('resolved ' + JSON.stringify(args)),
  (error) => console.log('rejected ' + error.code),
);
ac.abort();
setTimeout(() => ee.emit('x', 'late'), 10);
`,
    },
    argv: ['main.js'],
  },
  {
    // Node's `EventTarget` rethrows a listener's error on a later tick.
    name: 'events-add-abort-listener-throw',
    files: {
      'main.js': `const { addAbortListener } = require('node:events');
process.on('uncaughtException', (error) => console.log('uncaughtException: ' + error.message));
const ac = new AbortController();
addAbortListener(ac.signal, () => {
  throw new Error('from listener');
});
ac.abort();
console.log('after abort');
`,
    },
    argv: ['main.js'],
  },
  { name: 'util-aborted', files: { 'main.js': utilAbortedCase.code }, argv: ['main.js'] },
  { name: 'util-inspect-date', files: { 'main.js': inspectDateCase.code }, argv: ['main.js'] },
  {
    // `util.aborted` resists `stopImmediatePropagation()` via Cs (`installAbortSignalPatch`).
    name: 'util-aborted-stop-propagation',
    files: {
      'main.js': `const ac = new AbortController();
ac.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
require('node:util').aborted(ac.signal, {}).then((event) => console.log('resolved', event.type));
ac.abort();
setTimeout(() => console.log('done'), 10);
`,
    },
    argv: ['main.js'],
  },
  {
    // What a `node:` module names of the global object is that class, the realm's wrapper too, and
    // stays it when the program replaces the global one.
    name: 'global-classes-of-modules',
    files: {
      'main.mjs': `import { WebSocket, CloseEvent, MessageEvent } from 'node:http';
import url, { URLPattern } from 'node:url';
import threads, { BroadcastChannel, MessagePort } from 'node:worker_threads';
import { createRequire } from 'node:module';
const named = { WebSocket, CloseEvent, MessageEvent, URLPattern, BroadcastChannel, MessagePort };
const { port1 } = new threads.MessageChannel();
console.log(port1 instanceof MessagePort, port1 instanceof threads.MessagePort);
port1.close();
const channel = new BroadcastChannel('names');
console.log(channel instanceof threads.BroadcastChannel, new URLPattern({ pathname: '/:id' }).test('http://h/a'));
channel.close();
const same = (label) => {
  const require = createRequire(import.meta.url);
  const modules = { ...require('http'), ...require('url'), ...require('worker_threads') };
  for (const [name, value] of Object.entries(named))
    console.log(label, name, typeof value, value === globalThis[name], value === modules[name], Object.keys(url).length > 0);
};
same('as loaded');
for (const name of Object.keys(named)) globalThis[name] = class Other {};
same('replaced');
`,
    },
    argv: ['main.mjs'],
  },
  {
    name: 'event-target-through-proxy',
    files: { 'main.js': eventTargetThroughProxyProgram },
    argv: ['main.js'],
  },
  {
    name: 'abort-signal-through-proxy',
    files: { 'main.js': abortSignalThroughProxyProgram },
    argv: ['main.js'],
  },
  {
    name: 'abort-signal-by-prototype',
    files: { 'main.js': abortSignalByPrototypeProgram },
    argv: ['main.js'],
  },
  { name: 'util-types-is-proxy', files: { 'main.js': isProxyCase.code }, argv: ['main.js'] },
  {
    name: 'util-types-is-native-error',
    files: { 'main.js': isNativeErrorCase.code },
    argv: ['main.js'],
  },
];

/** Rows that need `SharedArrayBuffer`, Workers or child processes: the COI host only (no-COI has none by construction). */
export const coiBuiltinPrograms: readonly NodeFileProgram[] = [
  ...fatalReportCoiPrograms,
  // `node --test`, a process per file: the program's children start their own.
  {
    name: 'node-test-files',
    files: { ...RUN_FILES, 'main.cjs': RUN_FILES_IN_PROCESSES },
    argv: ['main.cjs'],
  },
  {
    name: 'node-test-snapshots',
    files: { ...SNAPSHOT_FILES, 'main.cjs': SNAPSHOTS_IN_PROCESSES },
    argv: ['main.cjs'],
  },
  {
    // Pinned: coverage, reruns, module mocks and watch are refused by name.
    name: 'node-test-refused',
    files: { ...REFUSED_FILES, 'main.cjs': REFUSED },
    argv: ['main.cjs'],
  },
  ...nextTickCoiNodeFilePrograms,
  ...openFileCoiPrograms,
  {
    name: 'process-active-child',
    files: { 'main.js': activeChildProgram },
    argv: ['main.js'],
  },
  {
    name: 'process-active-socket',
    files: { 'main.js': activeSocketProgram },
    argv: ['main.js'],
  },
  {
    name: 'worker-environment-data',
    files: { 'main.js': environmentDataProgram },
    argv: ['main.js'],
  },
  {
    name: 'net-end-then-reset',
    files: {
      'main.js': endThenResetCase.code,
      'reset.cjs': endThenResetCase.setup?.files?.['project/reset.cjs'] as string,
    },
    argv: ['main.js'],
  },
  ...workerErrorPrograms,
  ...workerPostMessagePrograms,
  ...workerDataPrograms,
  ...workerSyncWaitPrograms,
  ...workerThreadHostPrograms,
  ...portBetweenThreadsPrograms,
  ...portLogPrograms,
  ...receiveMessagePrograms,
  ...signalListenerPrograms,
  ...workerThreadFdPrograms,
  ...workerTransferListPrograms,
  ...workerExitTerminatePrograms,
  ...exitOutputSealPrograms,
  ...workerTerminateCutPrograms,
  {
    name: 'fs-write-shared-array-buffer-ownership',
    files: { 'main.js': writeSharedArrayBufferOwnershipCase.code },
    argv: ['main.js'],
  },
  {
    name: 'http-upload-outlives-client',
    files: {
      'main.js': readFileSync(new URL('upload-outlives-client.cjs', import.meta.url), 'utf8'),
    },
    argv: ['main.js'],
  },
  {
    // Pinned: runtime-js/fs-cp-replaced-file-identity.
    name: 'fs-cp-other-process',
    files: { 'main.js': cpOtherProcess },
    argv: ['main.js'],
    nodeStdout: cpOtherProcessNode,
  },
];

/** Process lifecycle, timer handles and fatal diagnostics. */
export const fatalPrograms: readonly NodeFileProgram[] = [
  ...fatalReportPrograms,
  ...uncaughtContextPrograms,
  ...rejectionContextPrograms,
  ...sourceMapPrograms,
  ...abortSignalTimeoutPrograms,
  ...domExceptionPrograms,
  ...timeoutPrograms.map(({ name, code }) => ({
    name,
    files: { 'main.js': code },
    argv: ['main.js'],
  })),
  {
    name: 'throw-top-level',
    files: { 'main.js': "throw new Error('boom');\n" },
    argv: ['main.js'],
  },
  {
    name: 'throw-nested-function',
    files: {
      'main.js':
        "const n = 1;\nfunction fail(value) {\n  throw new RangeError('bad ' + value);\n}\nfail(n);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'type-error-runtime',
    files: { 'main.js': 'const config = undefined;\nconsole.log(config.port);\n' },
    argv: ['main.js'],
  },
  {
    name: 'reference-error',
    files: { 'main.js': 'const a = 1;\n  startServer(a);\n' },
    argv: ['main.js'],
  },
  {
    name: 'throw-in-dependency',
    files: {
      'main.js': "const n = 0;\nrequire('./lib/dep');\n",
      'lib/dep.js': "function f() {\n  throw new TypeError('bad thing');\n}\nf();\n",
    },
    argv: ['main.js'],
  },
  // The loader's insertions around an `await` (ADR-0636) are in neither the line, the caret nor the
  // columns, and the engine's own message for the awaited value is the source's.
  {
    name: 'throw-after-await',
    files: {
      'main.js':
        "const load = async () => {\n  const a = await 1; const b = await a; throw new Error('late ' + b);\n};\nload();\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'throw-after-await-module',
    files: {
      'main.mjs':
        'const a = await 1; const run = async () => { await a; return (await a).missing(); };\nawait run();\n',
    },
    argv: ['main.mjs'],
  },
  {
    name: 'throw-in-awaited-executor',
    files: {
      'main.js':
        "(async () => {\n  const done = await new Promise(() => { throw new RangeError('no'); });\n})();\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'throw-from-timer',
    files: { 'main.js': "setTimeout(() => {\n  throw new Error('timer');\n}, 1);\n" },
    argv: ['main.js'],
  },
  {
    name: 'throw-from-async-function',
    files: {
      'main.js':
        "async function main() {\n  await null;\n  throw new Error('async');\n}\nmain();\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'unhandled-rejection-error',
    files: { 'main.js': "const p = 1;\nPromise.reject(new Error('rejected'));\n" },
    argv: ['main.js'],
  },
  {
    name: 'unhandled-rejection-non-error',
    files: { 'main.js': 'Promise.reject(42);\n' },
    argv: ['main.js'],
  },
  {
    name: 'throw-non-error-number',
    files: { 'main.js': 'const a = 1;\nthrow 42;\n' },
    argv: ['main.js'],
  },
  {
    name: 'throw-non-error-object',
    files: { 'main.js': 'throw { reason: "nope", code: 7 };\n' },
    argv: ['main.js'],
  },
  {
    name: 'error-with-cause',
    files: {
      'main.js':
        "function load() {\n  throw new Error('inner');\n}\ntry {\n  load();\n} catch (err) {\n  throw new Error('outer', { cause: err });\n}\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'rejection-with-props-cause-subclass',
    files: {
      'main.js':
        "class Bad extends Error {}\nconst e = new Bad('r', { cause: new Error('c') });\ne.code = 'E_X';\nPromise.reject(e);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'rejection-fs-enoent',
    files: { 'main.js': "require('fs').promises.readFile('missing.txt');\n" },
    argv: ['main.js'],
  },
  {
    name: 'rejection-after-stack-read',
    files: {
      'main.js':
        "(async () => {\n  try {\n    throw new Error('x');\n  } catch (e) {\n    console.log('failed:', String(e.stack).split('\\n')[0]);\n    throw e;\n  }\n})();\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'error-hostile-props',
    files: {
      'main.js': `const e = new Error('x');
e.detail = { get ran() { console.log('GETTER RAN'); return 1; }, a: { get bad() { throw new Error('g'); } } };
e.holes = new Array(1e5);
e.list = Array.from({ length: 150 }, (_, i) => i);
throw e;
`,
    },
    argv: ['main.js'],
  },
  {
    name: 'error-deep-cause',
    files: {
      'main.js':
        "let e = new Error('leaf');\nfor (let i = 0; i < 5000; i++) e = new Error('e' + i, { cause: e });\nthrow e;\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'error-throwing-proxy-cause',
    files: {
      'main.js':
        "const trap = () => {\n  throw new Error('trap');\n};\nthrow new Error('x', { cause: new Proxy({}, { get: trap, ownKeys: trap, getPrototypeOf: trap }) });\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'error-throwing-stack-getter',
    files: {
      'main.js':
        "const e = new Error('x');\nObject.defineProperty(e, 'stack', { get() { throw new Error('boom'); } });\nthrow e;\n",
    },
    argv: ['main.js'],
  },
  { name: 'throw-null', files: { 'main.js': 'const a = 1;\nthrow null;\n' }, argv: ['main.js'] },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-from-interval',
    files: {
      'main.js':
        "const h = setInterval(() => {\n  clearInterval(h);\n  throw new Error('interval');\n}, 0);\n",
    },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-from-immediate',
    files: { 'main.js': "setImmediate(() => {\n  throw new Error('immediate');\n});\n" },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-from-next-tick',
    files: { 'main.js': "process.nextTick(() => {\n  throw new Error('tick');\n});\n" },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-from-queue-microtask',
    files: { 'main.js': "queueMicrotask(() => {\n  throw new Error('microtask');\n});\n" },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-from-promise-reaction',
    files: { 'main.js': "Promise.resolve().then(() => {\n  throw new Error('reaction');\n});\n" },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-in-emitter-listener',
    files: {
      'main.js':
        "const EventEmitter = require('events');\nconst e = new EventEmitter();\ne.on('x', function onX() {\n  throw new Error('listener');\n});\ne.emit('x');\n",
    },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-in-fs-callback',
    files: {
      'main.js': "require('fs').readFile(__filename, () => {\n  throw new Error('fs');\n});\n",
    },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-in-new-function',
    files: { 'main.js': 'new Function(\'throw new Error("fn")\')();\n' },
    argv: ['main.js'],
  },
  {
    // Each way rifty calls user code: the frames' names, lines and columns.
    name: 'throw-in-indirect-eval',
    files: { 'main.js': '(0, eval)(\'throw new Error("indirect")\');\n' },
    argv: ['main.js'],
  },
  {
    // The guest's Buffer names (isolate guest bundle; browser-unit runs the published Workers).
    name: 'throw-in-buffer-method',
    files: {
      'main.js':
        "const b = Buffer.from('a');\nconsole.log(Buffer.name, b.constructor.name);\nBuffer.prototype.boom = function () {\n  throw new Error('buf');\n};\nb.boom();\n",
    },
    argv: ['main.js'],
  },
  {
    // Node's listOnTimeout destroys a timer whose `_onTimeout` was nulled.
    name: 'interval-nulled-on-timeout',
    files: {
      'main.js':
        "let n = 0;\nconst f = function () {\n  if (++n === 3) {\n    clearInterval(h);\n    console.log('done', n);\n  }\n};\nconst h = setInterval(f, 1);\nh._onTimeout = null;\nsetTimeout(() => {\n  h._onTimeout = f;\n  console.log('back');\n}, 20);\n",
    },
    argv: ['main.js'],
  },
  {
    // Node's clearTimeout: no `_onTimeout` → nothing; listOnTimeout destroys it.
    name: 'interval-getter-null-on-timeout',
    files: {
      'main.js':
        "const h = setInterval(() => {}, 1);\nObject.defineProperty(h, '_onTimeout', {\n  get() {\n    return null;\n  },\n});\n",
    },
    argv: ['main.js'],
  },
  {
    // Node's clearTimeout writes `_onTimeout = null` through a guest setter that clears again.
    name: 'interval-setter-clears-itself',
    files: {
      'main.js':
        "let sets = 0;\nlet stored = () => {};\nconst h = setInterval(() => {}, 1);\nObject.defineProperty(h, '_onTimeout', {\n  get() {\n    return stored;\n  },\n  set(v) {\n    sets++;\n    stored = v;\n    clearInterval(h);\n  },\n});\nclearInterval(h);\nconsole.log('sets', sets, stored);\n",
    },
    argv: ['main.js'],
  },
  {
    // A number reaches a timer only via its `Symbol.toPrimitive` id in Node.
    name: 'timer-not-cleared-by-unrelated-number',
    files: {
      'main.js':
        "const t = setTimeout(() => console.log('fired'), 5);\nfor (let i = 0; i < 200; i++) clearTimeout(i);\n",
    },
    argv: ['main.js'],
  },
  {
    // Node drops a timer's numeric id after its callback, not before.
    name: 'numeric-clear-inside-callback',
    files: {
      'main.js':
        "const h = setTimeout(() => {\n  clearTimeout(+h);\n  console.log(h._onTimeout === null);\n  throw new Error('numeric-clear');\n}, 1);\n",
    },
    argv: ['main.js'],
  },
  {
    // Node's clearTimeout of a nulled `_onTimeout` leaves the timer enrolled.
    name: 'interval-cleared-after-null',
    files: {
      'main.js':
        "let n = 0;\nconst f = () => {\n  if (++n === 3) {\n    clearInterval(h);\n    console.log('n', n);\n  }\n};\nconst h = setInterval(f, 1);\nh._onTimeout = null;\nclearInterval(h);\nh._onTimeout = f;\n",
    },
    argv: ['main.js'],
  },
  {
    // `-e`: a `stack` getter throwing on its second read (browser hosts' report).
    name: 'eval-stack-getter-second-read',
    files: {
      'main.js':
        "const e = new Error('original');\nlet n = 0;\nObject.defineProperty(e, 'stack', {\n  get() {\n    if (n++) throw new Error('getter');\n    return 'Error: original\\n    at here';\n  },\n});\nthrow e;\n",
    },
    argv: ['-e', "require('./main.js')"],
    line: `-e "require('./main.js')"`,
  },
  {
    // Inside its own callback Node keeps `_onImmediate` until it returns.
    name: 'clear-immediate-in-own-callback',
    files: {
      'main.js':
        'const h = setImmediate(function () {\n  clearImmediate(h);\n  console.log(this._onImmediate === null);\n});\n',
    },
    argv: ['main.js'],
  },
  {
    // `stack` read once before the report: a getter throwing on a later read.
    name: 'throw-stack-getter-second-read',
    files: {
      'main.js':
        "const e = new Error('original');\nlet n = 0;\nObject.defineProperty(e, 'stack', {\n  get() {\n    if (n++) throw new Error('getter');\n    return 'Error: original\\n    at here';\n  },\n});\nthrow e;\n",
    },
    argv: ['main.js'],
  },
  {
    // The `Function` helper name must not be a binding the file declares (escaped).
    name: 'function-helper-escaped-name',
    files: {
      'main.js':
        "const \\u0024r000000 = 7;\nconsole.log(Function('return 5')(), \\u0024r000000);\n",
    },
    argv: ['main.js'],
  },
  {
    // A shorthand `{ Function }` key is expanded by the rewrite (declared column).
    name: 'throw-in-shorthand-function',
    files: { 'main.js': 'const o = { Function }; new o.Function(\'throw new Error("x")\')();\n' },
    argv: ['main.js'],
  },
  {
    name: 'throw-in-direct-eval',
    files: { 'main.js': 'eval(\'function f() {\\n  throw new Error("ev");\\n}\\nf();\');\n' },
    argv: ['main.js'],
  },
  {
    name: 'error-with-props',
    files: { 'main.js': "const err = new TypeError('x');\nerr.code = 'E_X';\nthrow err;\n" },
    argv: ['main.js'],
  },
  {
    name: 'rethrow-in-catch',
    files: {
      'main.js':
        "function parse() {\n  return JSON.parse('{bad');\n}\ntry {\n  parse();\n} catch (err) {\n  console.log('cleanup');\n  throw err;\n}\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'throw-in-callback',
    files: {
      'main.js': "[1, 2].forEach((n) => {\n  if (n === 2) throw new Error('item ' + n);\n});\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'throw-from-named-timer',
    files: {
      'main.js': "function tick() {\n  throw new Error('tick');\n}\nsetTimeout(tick, 1);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'rethrow-after-import',
    files: {
      'main.js': "import('./dep.js').catch((err) => setTimeout(() => {\n  throw err;\n}, 1));\n",
      'dep.js': "const a = 1;\nthrow new Error('dep');\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'listener-logs-and-rethrows',
    files: {
      'main.js':
        "process.on('uncaughtException', (err) => {\n  console.log('log');\n  throw err;\n});\nsetTimeout(() => {\n  throw new Error('a');\n}, 1);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'listener-rethrows-from-later-timer',
    files: {
      'main.js':
        "process.once('uncaughtException', (e) => {\n  setTimeout(() => {\n    throw e;\n  }, 5);\n});\nsetTimeout(() => {\n  throw new Error('first');\n}, 1);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'fatal-with-queued-timer',
    files: {
      'main.js':
        "setTimeout(() => {\n  throw new Error('a');\n}, 1);\nsetTimeout(() => console.log('queued'), 1);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'fatal-with-queued-in-callback',
    files: {
      'main.js':
        "setTimeout(() => {\n  setTimeout(() => console.log('queued'), 0);\n  setImmediate(() => console.log('immediate'));\n  throw new Error('a');\n}, 1);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'fatal-with-queued-exit-zero',
    files: {
      'main.js':
        "setTimeout(() => {\n  throw new Error('a');\n}, 1);\nsetTimeout(() => process.exit(0), 1);\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'rejection-with-queued-work',
    files: {
      'main.js':
        "Promise.reject(new Error('r'));\nsetTimeout(() => console.log('queued'), 0);\nprocess.nextTick(() => console.log('tick'));\n",
    },
    argv: ['main.js'],
  },
  {
    name: 'syntax-error-entry',
    files: { 'main.js': 'const a = 1;\nlet x = ;\n' },
    argv: ['main.js'],
  },
  {
    name: 'stray-closing-brace',
    files: {
      'main.js':
        'function a() {\n  console.log("a");\n}}\nconsole.log("top");\nfunction b() {\n  console.log("b");\n}\n',
    },
    argv: ['main.js'],
  },
  {
    name: 'stray-brace-closed-later',
    files: { 'main.js': 'console.log("start");\n}\nconsole.log("after");\n{\n' },
    argv: ['main.js'],
  },
  {
    name: 'wrapper-escape',
    files: { 'main.js': 'console.log("inside");\n}); console.log("escaped"); (function () {\n' },
    argv: ['main.js'],
  },
  {
    name: 'syntax-error-dependency',
    files: { 'main.js': "require('./lib/broken');\n", 'lib/broken.js': 'function (\n' },
    argv: ['main.js'],
  },
  {
    name: 'syntax-error-missing-paren',
    files: { 'main.js': 'const a = 1;\nfoo((a) });\n' },
    argv: ['main.js'],
  },
  { name: 'module-not-found-entry', files: {}, argv: ['missing.js'] },
  {
    name: 'module-not-found-dependency',
    files: { 'main.js': "const x = 1;\nrequire('./nope');\n" },
    argv: ['main.js'],
  },
  {
    name: 'module-not-found-package',
    files: { 'main.js': "require('left-pad');\n" },
    argv: ['main.js'],
  },
  {
    name: 'esm-throw',
    files: { 'main.mjs': "const a = 1;\nthrow new Error('esm');\n" },
    argv: ['main.mjs'],
  },
  {
    name: 'esm-syntax-error',
    files: { 'main.mjs': 'const a = 1;\nlet x = ;\n' },
    argv: ['main.mjs'],
  },
];

export interface NodeFileOutcome {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
}

/**
 * Every oracle root's length, on every platform: the rifty root matches it
 * (`nodeFileRoot`), so inspect breaks printed paths alike and the pins hold on
 * Linux (`/tmp/…`) and macOS (`/private/var/folders/…`).
 */
const ORACLE_ROOT_LENGTH = 96;

/** Live `node <argv>` in a fresh temp dir; `root` is a realpath dir of `ORACLE_ROOT_LENGTH`. */
export async function runNodeFileOracle(
  program: NodeFileProgram,
): Promise<NodeFileOutcome & { readonly root: string; readonly version: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'rifty-node-file-'));
  const temp = await realpath(directory);
  const width = ORACLE_ROOT_LENGTH - temp.length - 1;
  const physical = `${temp}/${'r'.repeat(Math.max(width, 1))}`;
  try {
    // A longer TMPDIR cannot give every platform one root length: refused, cleaned up.
    if (width < 1) throw new Error(`TMPDIR ${temp} is longer than ${ORACLE_ROOT_LENGTH - 2}`);
    await mkdir(physical);
    for (const [path, content] of Object.entries(program.files)) {
      await mkdir(dirname(join(physical, path)), { recursive: true });
      await writeFile(join(physical, path), content);
    }
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...program.argv], {
        cwd: physical,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { NO_COLOR: '1', PATH: dirname(process.execPath) },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.once('error', reject);
      child.once('close', (exitCode) => {
        let witness: string | null | undefined;
        if (program.witness !== undefined) {
          try {
            witness = readFileSync(join(physical, program.witness), 'utf8');
          } catch {
            witness = null;
          }
        }
        resolve({
          root: physical,
          version: process.version,
          stdout: withWitness(program.nodeDeclared?.(stdout) ?? stdout, witness),
          stderr,
          exitCode,
        });
      });
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * The one normalization: the oracle temp dir and the rifty project root both
 * read `<root>`. One declared projection of the ORACLE only (goal
 * ADR-0571 Decision 2): Node's own `node:*` source has no
 * rifty counterpart — its frames are deleted, a report header naming it
 * (`node:…:N`, source, caret, blank) is deleted, the `... N lines matching
 * cause stack trace ...` line the frames feed is deleted, and an inspect props
 * opener ` {` or comma on a deleted frame moves to the previous line; nothing else is
 * rewritten (a frameless result keeps its unbracketed header).
 */
export function nodeFileExpected(
  oracle: NodeFileOutcome & { readonly root: string },
): NodeFileOutcome {
  const kept: string[] = [];
  const lines = oracle.stderr.split('\n');
  // A header naming Node's own source (`node:internal/…:N`, line, caret, blank).
  // The blank line leads above a thrown value that is no native Error.
  if (/^node:\S+:\d+$/u.test(lines[lines[0] === '' ? 1 : 0] ?? '')) lines.splice(0, 4);
  for (const line of lines) {
    if (/^\s+\.\.\. \d+ lines? matching cause stack trace \.\.\.$/u.test(line)) continue;
    const internal =
      /^\s+at (?:async )?(?:.* \()?(?:node:|\[eval\]-wrapper:)[^)\s]*?\)?( \{|,)?$/u.exec(line);
    if (internal === null) kept.push(line);
    // inspect's props opener or list comma on the last frame line moves up a line.
    else if (internal[1] !== undefined) kept.push(`${kept.pop() ?? ''}${internal[1]}`);
  }
  return nodeFileNormalized({ ...oracle, stderr: kept.join('\n') }, oracle.root);
}

/**
 * A rifty project root under `parent` as long as the oracle's temp dir, so
 * util.inspect's 80-column line breaking over printed paths decides alike on
 * both sides of the one `<root>` rewrite.
 */
export function nodeFileRoot(parent: string, name: string, oracleRoot: string): string {
  const width = oracleRoot.length - parent.length;
  if (width < name.length)
    throw new Error(`oracle root ${oracleRoot} is shorter than ${parent}${name}`);
  return `${parent}${name.padEnd(width, '_')}`;
}

/**
 * A program's own text can carry rifty's runtime frames at the dev server's URLs: a served
 * runtime location reads `<runtime>/packages/<file>` (port, checkout path and
 * line:column dropped), so a pin holds on every machine; of a generated file the line:column alone.
 */
const RUNTIME_LOCATION =
  /https?:\/\/[^\s()]*?\/packages\/([^\s():?]+)(?:\?[^\s():]*)?(?::\d+){0,2}/gu;

export function nodeFileNormalized(outcome: NodeFileOutcome, root: string): NodeFileOutcome {
  const paths = (text: string) =>
    text
      .split(root)
      .join('<root>')
      .replace(RUNTIME_LOCATION, '<runtime>/packages/$1')
      .replace(/(node:internal\/test_runner):\d+:\d+/gu, '$1');
  return {
    stdout: paths(outcome.stdout),
    stderr: paths(outcome.stderr),
    exitCode: outcome.exitCode,
  };
}

export type NodeFileHost = 'no-COI' | 'COI' | 'isolate';

/**
 * Each row's verdict per host (`node-file-pins.json`): `"node"` — equal to
 * Node; `"invariant"` — a racing row (`nodeInvariant`) where rifty races too:
 * its stdout keeps the invariant, stderr and status equal Node's; otherwise rifty's exact normalized outcome, which must also still
 * differ from Node, so any change (a fix or a new defect) fails until the pin
 * moves. Every pinned row is a named compat row (process.md "Fatal error
 * stderr bytes" and `events.addAbortListener`, modules.md, isolate-host.md). Regenerate from
 * `NODE_FILE_DUMP` output only after reading the diff.
 */
export const nodeFilePins = JSON.parse(
  readFileSync(new URL('./node-file-pins.json', import.meta.url), 'utf8'),
) as Readonly<Record<NodeFileHost, Readonly<Record<string, NodeFilePin>>>>;

type NodeFilePin =
  | NodeFileOutcome
  | 'node'
  | 'invariant'
  | 'host-delay-order'
  | 'worker-post-order';

interface Expectation {
  toEqual(expected: unknown): void;
  toContain(item: unknown): void;
  not: { toEqual(expected: unknown): void };
}

/** Each racing row's invariant check, by program name (`nodeInvariant` holds its text). */
const nodeFileInvariants: ReadonlyMap<string, Invariant> = new Map([
  ...tooLate.flatMap((row) =>
    'invariant' in row.node
      ? [[`fs-signal-too-late-${row.name}`, row.node.invariant] as const]
      : [],
  ),
  ...workerErrorInvariants,
  ...exitOutputSealInvariants,
]);
function invariantOf(program: NodeFileProgram): Invariant {
  const invariant = nodeFileInvariants.get(program.name);
  if (invariant === undefined || invariant.text !== program.nodeInvariant)
    throw new Error(`${program.name}: no invariant check for «${program.nodeInvariant}»`);
  return invariant;
}

/** One row's assertion against its pin; `assert` is vitest's or playwright's (soft) expect. */
export function nodeFileVerdict(
  assert: (actual: unknown, message?: string) => Expectation,
  host: NodeFileHost,
  row: {
    readonly program: NodeFileProgram;
    readonly expected: NodeFileOutcome;
    readonly actual: NodeFileOutcome;
  },
): void {
  const label = `${host} ${row.program.name}`;
  const pin = nodeFilePins[host][row.program.name];
  if (pin === undefined) throw new Error(`${label}: no pin in node-file-pins.json`);
  // Rows that record Node's line: the live oracle must still print it (a pin says nothing otherwise).
  if (row.program.nodeStdout !== undefined)
    assert(row.expected.stdout, `${label}: live Node vs its recorded line`).toEqual(
      row.program.nodeStdout,
    );
  const invariant = row.program.nodeInvariant === undefined ? undefined : invariantOf(row.program);
  // The received value is the clause a line breaks (null when it holds).
  if (invariant !== undefined) {
    const keeps = `keeps its race's invariant (${invariant.text})`;
    assert(invariant.broken(row.expected.stdout), `${label}: live Node ${keeps}`).toEqual(null);
    assert(invariant.broken(row.actual.stdout), `${label}: rifty ${keeps}`).toEqual(null);
    if (row.program.name === 'worker-error-order') {
      assert(row.actual.stderr, `${label} stderr vs Node`).toEqual(row.expected.stderr);
      assert(row.actual.exitCode, `${label} status vs Node`).toEqual(row.expected.exitCode);
    }
  }
  // Chromium may clamp all four or run the two initially-zero tasks first.
  // backlog/runtime-js/timeout-host-order: each delay keeps its own order.
  if (pin === 'host-delay-order') {
    const { expected, actual } = row;
    assert(expected.stdout, label).toEqual('["one"]\n["zero"]\n["refresh"]\n["omitted"]\n');
    const lines = actual.stdout.split('\n');
    assert(lines.toSorted(), label).toEqual(expected.stdout.split('\n').toSorted());
    assert(lines.indexOf('["one"]') < lines.indexOf('["refresh"]'), label).toEqual(true);
    assert(lines.indexOf('["zero"]') < lines.indexOf('["omitted"]'), label).toEqual(true);
    assert({ ...actual, stdout: expected.stdout }, label).toEqual(expected);
    return;
  }
  // Node v24.16.0: STDIO_PAYLOAD (kPort) and 'bye' (kPublicPort) race. Both precede exit.
  if (pin === 'worker-post-order') {
    const beforePair = ({ stdout, ...rest }: NodeFileOutcome) => {
      const lines = stdout.split('\n');
      assert(lines.slice(-2), label).toEqual(['exit 0', '']);
      assert(lines.slice(-4, -2).sort(), label).toEqual([
        'parent got bye',
        'thread stdout after its refused posts',
      ]);
      return { ...rest, stdout: lines.slice(0, -4) };
    };
    assert(beforePair(row.actual), `${label} vs Node`).toEqual(beforePair(row.expected));
    return;
  }
  if (pin === 'invariant') {
    if (invariant === undefined) throw new Error(`${label}: pinned "invariant" without one`);
    assert(row.actual.stderr, `${label} stderr vs Node`).toEqual(row.expected.stderr);
    assert(row.actual.exitCode, `${label} status vs Node`).toEqual(row.expected.exitCode);
    return;
  }
  if (pin === 'node') {
    if (invariant !== undefined)
      throw new Error(`${label}: Node races, it cannot be pinned "node"`);
    assert(row.actual, `${label} vs Node`).toEqual(row.expected);
    return;
  }
  assert(row.actual, `${label} vs its pin (a change: read the diff, then move the pin)`).toEqual(
    pin,
  );
  if (invariant !== undefined) return;
  assert(row.actual, `${label}: pinned row equals Node — pin it "node"`).not.toEqual(row.expected);
}

/**
 * Dev aid: `NODE_FILE_DUMP=<dir>` writes each host's rows for diffing, merged by program name
 * with what an earlier test of the same host wrote (a failed test restarts the worker).
 */
export function nodeFileDump(host: NodeFileHost, rows: readonly unknown[]): void {
  const dir = process.env.NODE_FILE_DUMP;
  if (dir === undefined) return;
  const path = join(dir, `node-file-${host}.json`);
  const nameOf = (row: unknown) => (row as { program: NodeFileProgram }).program.name;
  const fresh = new Set(rows.map(nameOf));
  let earlier: unknown[] = [];
  try {
    earlier = JSON.parse(readFileSync(path, 'utf8')) as unknown[];
  } catch {
    earlier = [];
  }
  const merged = [...earlier.filter((row) => !fresh.has(nameOf(row))), ...rows];
  writeFileSync(path, JSON.stringify(merged, null, 2));
}
