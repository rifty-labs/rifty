/**
 * Run a VFS Node entry through the rifty module loader (ADR-0137).
 *
 * Shared by the shell `.bin` executor (a `node_modules/.bin/<name>` launcher
 * shim) and `child_process` (`node <script>`): both need a Node entry executed
 * with shebang stripping AND relative `import`/`require` resolved against the
 * VFS — which only `createModuleLoader` does. The kernel's raw `kind:'source'`
 * path (`new AsyncFunction`) does neither, so it cannot run either.
 *
 * `.bin` launchers are NOT executed as text: a launcher is
 * `#!/usr/bin/env node` + `import('../<pkg>/<bin>')`, and dynamic `import()`
 * inside a CJS module is not routed to the loader. Instead we read the shim,
 * pull its launcher target, and import THAT through the loader (resolved
 * against the shim's own path) — running the real bin (CJS or ESM).
 *
 * Pure module-loader work; the caller runs it inside the Worker realm where the
 * VFS sync mirror and the Node `process` shim are already installed.
 */

import { NotImplementedError, primordials } from '@riftydev/io';
import { resetCpuTime, startCpuTime } from '@riftydev/io/internal';
import type { FsSync } from '@riftydev/vfs';
import { linkView } from '@riftydev/vfs/internal';
import {
  drainProgramEntry,
  registerNodeEvalDrainLifecycle,
} from '../internal/event-loop-keepalive.ts';
import { nodeOptionGap } from '../internal/node-command-line.ts';
import { startNodeProcessIpc } from '../internal/node-ipc-inbox.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { forgetUncountedSources, isSharedRealm } from '../internal/pending-imports.ts';
import { checkNodeSyntax } from '../module-loader/check-syntax.ts';
import { ModuleLoadError } from '../module-loader/errors.ts';
import type { EsmTransformStore } from '../module-loader/esm-transform-store.ts';
import {
  type ModuleLoader,
  type NodeEvalScriptRunner,
  createModuleLoader,
  createNodeEvalScriptRunner,
  prepareNodeEvalCompiler,
  projectNodeEvalError,
} from '../module-loader/loader.ts';
import { mainAt, mainByUrl } from '../module-loader/main-routing.ts';
import { isBrokenEsModule, parsesAsJavaScriptScript } from '../module-loader/node-eval-error.ts';
import {
  installNodeEvalBuiltinGlobals,
  nodeEvalSource,
} from '../module-loader/node-eval-globals.ts';
import type { ModuleAnalysisLookup } from '../module-loader/resolved-module-read.ts';
import { detectJavaScriptKind } from '../module-loader/resolver-profile.ts';
import type { TwinSubstitution } from '../module-loader/twin-substitution.ts';
import { type InspectOptions, followPromise, formatNodeEvalPrintValue } from '../repl/inspect.ts';
import { autoInspectOptions } from './console.ts';
import { forgetEntryEvaluation } from './entry-unsettled-await.ts';
import { setFatalEvalRejection, setFatalEvalSource } from './fatal-report.ts';
import { refreshRuntimeJsProcessBuiltin } from './groups/base.ts';
import { WORKER_EVAL, evalModuleGap, isModuleSource } from './node-entry-eval-name.ts';
import {
  importNodeMain,
  importPreloads,
  nodeError,
  publishMainModule,
  refuseInputType,
} from './node-entry-main.ts';
import { startNodeProcess } from './node-entry-options.ts';
import { installPerformance } from './perf_hooks.ts';
import {
  type UncaughtOrigin,
  completeNodeProcessFatal,
  dispatchUncaughtException,
  fatalReportText,
  forgetNodeProcessFatal,
  isRiftyProcessExit,
  nodeFatalReportInstalled,
  terminateFatalToParent,
} from './process-lifecycle-events.ts';

const utf8 = new TextDecoder();
const utf8KeepingBom = new TextDecoder('utf-8', { ignoreBOM: true });
const reflectApplyPrimordial = Reflect.apply;
const PromisePrimordial = Promise;
const reflectDeletePropertyPrimordial = Reflect.deleteProperty;

interface NodeEvalTerminalProcess {
  /** `-p`: the global console's `log` once the script has run, called bare (Node's `internal/process/execution`). */
  printer(): (value: unknown) => void;
  /** The global console's options for stdout (a promise's `-p` line). */
  printOptions(): InspectOptions;
  writeStderr(chunk: string): void;
  terminateFatal(reason: unknown): unknown;
}

function captureNodeEvalTerminalProcess(): NodeEvalTerminalProcess {
  // Node's `require('internal/console/global')`: the console the program started with.
  const programConsole = globalThis.console as unknown as { readonly log: unknown };
  const process = (
    globalThis as typeof globalThis & {
      process?: {
        readonly stdout?: { readonly write?: (chunk: string) => unknown };
        readonly stderr?: { readonly write?: (chunk: string) => unknown };
        readonly exit?: (code?: unknown) => unknown;
      };
    }
  ).process;
  const stdout = process?.stdout;
  const stderr = process?.stderr;
  const writeStderr = stderr?.write;
  const exit = process?.exit;
  if (
    process === undefined ||
    stdout === undefined ||
    stderr === undefined ||
    typeof writeStderr !== 'function' ||
    typeof exit !== 'function'
  ) {
    throw new Error('node eval requires the active process stdout, stderr, and exit');
  }
  return {
    printer() {
      const log = programConsole.log as (value: unknown) => void;
      return (value) => reflectApplyPrimordial(log, undefined, [value]);
    },
    printOptions: () => autoInspectOptions(stdout),
    writeStderr(chunk) {
      reflectApplyPrimordial(writeStderr, stderr, [chunk]);
    },
    terminateFatal(reason) {
      const completed = completeNodeProcessFatal(process, reason);
      if (completed !== null) return completed;
      return reflectApplyPrimordial(exit, process, [1]);
    },
  };
}

/**
 * Real-Node printed form of an uncaught CJS-loader `MODULE_NOT_FOUND`: the
 * `Error: <message>` line — the message already carries Node's `Require stack:`
 * block when the require-stack is non-empty — followed by the inspected tail of
 * the error's own props, `{ code, requireStack }`. ALL stack frames are dropped:
 * the `node:internal/…` loader frames have no in-browser equivalent (and are
 * version-specific noise tooling does not match on), and rifty does not
 * synthesize the Node-style user call-site frame either — so a nested miss omits
 * the `at <file>` line Node would interleave (an entry miss has no user frame
 * anyway). The `Node.js vX` trailer is likewise omitted. `requireStack` uses
 * Node's INLINE array form (`[]` / `[ 'a', 'b' ]`) — faithful for the common
 * short-path case; util.inspect's multi-line wrap for long paths + single-quote
 * escaping are not reproduced. See docs/public/compat/process.md.
 */
function formatNodeModuleNotFound(err: ModuleLoadError): string {
  const stack = err.requireStack ?? [];
  const inspected = stack.length === 0 ? '[]' : `[ ${stack.map((p) => `'${p}'`).join(', ')} ]`;
  return `Error: ${err.message}\n{\n  code: '${err.code}',\n  requireStack: ${inspected}\n}`;
}

/** A guest value whose traps throw (a revoked Proxy) is no loader miss. */
function isLoaderMiss(err: unknown): err is ModuleLoadError {
  try {
    return (
      err instanceof ModuleLoadError &&
      err.code === 'MODULE_NOT_FOUND' &&
      err.requireStack !== undefined
    );
  } catch {
    return false;
  }
}

/**
 * Surface an uncaught `MODULE_NOT_FOUND` as Node's CJS-loader Error. The kernel
 * worker-entry writes `err.stack` to the child stderr, so set it to the printed
 * form above (plain `Error` name, no rifty `ModuleLoadError` name / frames).
 * `code`/`requireStack` ride along for error-matching tooling.
 *
 * Gated on `requireStack` being present: the resolver sets it ONLY on the
 * CJS-loader-shaped misses (a missing entry — incl. `.mjs`, which Node runs
 * through the CJS loader — and a nested `require()`). Every other error, an
 * `import`'s `ERR_MODULE_NOT_FOUND` too, propagates unchanged.
 */
function asNodePrintedError(err: unknown): unknown {
  if (isLoaderMiss(err)) {
    const out = new Error(err.message) as Error & {
      code?: string;
      requireStack?: readonly string[];
    };
    out.stack = formatNodeModuleNotFound(err);
    out.code = err.code;
    out.requireStack = err.requireStack;
    return out;
  }
  return err;
}

/**
 * The launcher target of a linker `.bin` shim — the relative specifier in its
 * `import('…')`, or `null` when `source` is not a recognizable launcher.
 */
export function parseBinLauncherTarget(source: string): string | null {
  const m = source.match(/import\(\s*['"]([^'"]+)['"]\s*\)/);
  return m ? (m[1] as string) : null;
}

/**
 * `.bin/<name>` as npm writes it: a link to the bin (ADR-0596). Linux execs the target by its
 * shebang; a node one runs as `node <link>` (main resolved through the real path). Any other
 * interpreter, or none (`sh` fallback), stays a loud gap.
 */
function binIsNodeLink(view: FsSync, path: string): boolean {
  if (view.lstatSync(path).isSymbolicLink !== true) return false;
  const head = utf8.decode(view.readFileRangeSync(path, 0, 256)).split('\n', 1)[0] as string;
  if (head.startsWith('#!') && /\bnode\b/.test(head)) return true;
  throw new NotImplementedError(
    'runtime-js.bin-launcher',
    `node_modules/.bin link to a non-node program: ${path} (${head.startsWith('#!') ? head : 'no shebang'})`,
  );
}

export interface RunNodeProgramEntryOptions {
  readonly kind?: 'program';
  readonly vfs: FsSync;
  /** Absolute VFS path: a `.bin` launcher shim when `bin`, else a Node script. */
  readonly entryPath: string;
  readonly cwd: string;
  /** `entryPath` is a `node_modules/.bin/<name>` launcher — run its target. */
  readonly bin?: boolean;
  /** Loader factory seam (tests inject; production uses the real loader). */
  readonly createLoader?: (
    vfs: FsSync,
    opts: {
      cwd: string;
      twinSubstitution?: TwinSubstitution;
      esmTransformStore?: EsmTransformStore;
      precomputedAnalysis?: ModuleAnalysisLookup;
    },
  ) => ModuleLoader;
  /** Optional load-time native-package → twin redirect hook. */
  readonly twinSubstitution?: TwinSubstitution;
  /** The session's ESM transform store (ADR-0631); absent = every realm transforms alone. */
  readonly esmTransformStore?: EsmTransformStore;
  /** The loader's analyses computed ahead (`ModuleLoaderOptions.precomputedAnalysis`). */
  readonly precomputedAnalysis?: ModuleAnalysisLookup;
}

export interface RunNodeEvalEntryOptions {
  readonly kind: 'eval';
  readonly vfs: FsSync;
  readonly cwd: string;
  readonly source: string;
  /** The program is what `process.stdin` delivers up to its end; `source` is ''. */
  readonly fromStdin?: true;
  readonly print: boolean;
  /** `--input-type=commonjs` for an embedder whose process has no `execArgv` to say it. */
  readonly explicitCommonJs?: boolean;
  /**
   * ES module source runs as one, by syntax or `--input-type`. Absent (the isolate host): the
   * source has no ES modules, `import()` included.
   */
  readonly esModule?: true;
  /** Optional load-time native-package → twin redirect hook. */
  readonly twinSubstitution?: TwinSubstitution;
  /** The loader's analyses computed ahead (`ModuleLoaderOptions.precomputedAnalysis`). */
  readonly precomputedAnalysis?: ModuleAnalysisLookup;
}

/** A worker thread's `new Worker(source, { eval: true })` program. */
export interface RunNodeWorkerEvalEntryOptions {
  readonly kind: 'worker-eval';
  readonly vfs: FsSync;
  readonly cwd: string;
  readonly source: string;
  /** Optional load-time native-package → twin redirect hook. */
  readonly twinSubstitution?: TwinSubstitution;
}

export type RunNodeEntryOptions =
  | RunNodeProgramEntryOptions
  | RunNodeEvalEntryOptions
  | RunNodeWorkerEvalEntryOptions;

function exportedPromise(ns: Record<string, unknown>): PromiseLike<unknown> | null {
  const candidates = [ns.__promise];
  const d = ns.default;
  if (d && (typeof d === 'object' || typeof d === 'function')) {
    candidates.push((d as Record<string, unknown>).__promise);
  }
  for (const candidate of candidates) {
    if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) continue;
    const then = (candidate as { then?: unknown }).then;
    if (typeof then === 'function') return candidate as PromiseLike<unknown>;
  }
  return null;
}

/** Node's `readStdin` (`internal/process/execution`): the program is fd 0 up to its end. */
function readStdinProgram(): Promise<string> {
  const { stdin } = globalThis.process;
  return new PromisePrimordial((resolve, reject) => {
    let source = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => {
      source += chunk;
    });
    stdin.once('error', reject);
    stdin.on('end', () => {
      stdin.removeListener('error', reject);
      resolve(source);
    });
  });
}

/**
 * ADR-0445: Node delivers an entry's failure to `uncaughtException`; a handled one leaves the
 * loop running. The fatal report prints the loader's error in Node's shape itself, frames
 * included; the text-built stand-in is for hosts that print `err.stack`.
 */
function entryFailed(err: unknown, origin: UncaughtOrigin): void {
  const printed = nodeFatalReportInstalled() ? err : asNodePrintedError(err);
  const outcome = dispatchUncaughtException(printed, origin);
  if (outcome.kind === 'handled') return;
  if (outcome.kind === 'exited') throw outcome.signal;
  throw terminateFatalToParent(printed) ?? printed;
}

/** Import the resolved Node entry (or a `.bin` launcher's target) via the loader. */
export async function runNodeEntry(opts: RunNodeEntryOptions): Promise<void> {
  refreshRuntimeJsProcessBuiltin();
  installPerformance();
  // A reused in-process process (no-COI) starts without a previous run's main.
  const process = (globalThis as { process?: object }).process;
  if (process !== undefined) reflectDeletePropertyPrimordial(process, 'mainModule');
  setFatalEvalSource(null);
  forgetNodeProcessFatal();
  forgetEntryEvaluation();
  forgetUncountedSources();
  startNodeProcess(opts.vfs, opts.cwd);
  resetCpuTime();
  const options = nodeStartupOptions();
  // After `--import` a program runs inside the promise that loads the preloads; an eval Worker loads none (Node).
  const imports = opts.kind !== 'worker-eval' && options.imports.length > 0;
  let origin: UncaughtOrigin = imports ? 'unhandledRejection' : 'uncaughtException';
  if (opts.kind === 'eval') {
    // Capture the installed process capabilities before guest code can replace
    // `process`, its streams, or their methods. Late eval terminals are runtime
    // work and must not trust guest-mutated globals.
    const terminalProcess = captureNodeEvalTerminalProcess();
    const name = opts.fromStdin ? '[stdin]' : '[eval]';
    const module = options.inputType === 'module';
    const commonJs = opts.explicitCommonJs === true || options.inputType === 'commonjs';
    if (module && !opts.esModule) throw nodeOptionGap('--input-type=module');
    // Read before the preloads run: nothing they queue comes before the text.
    const help = options.help && {
      given: options.help,
      ...(await import('../node-cli-info/text.ts')),
    };
    // TODO(backlog: runtime-js/node-cli-typescript-eval-context)
    if (help === undefined && options.inputType?.endsWith('-typescript'))
      throw new NotImplementedError('runtime-js.node-eval-typescript-context');
    const runner = createNodeEvalScriptRunner({
      vfs: opts.vfs,
      cwd: opts.cwd,
      explicitCommonJs: commonJs,
      name,
      imports: opts.esModule === true,
      ...(opts.twinSubstitution === undefined ? {} : { twinSubstitution: opts.twinSubstitution }),
      ...(opts.precomputedAnalysis === undefined
        ? {}
        : { precomputedAnalysis: opts.precomputedAnalysis }),
    });
    try {
      requirePreloads(runner.loader, opts.cwd);
      if (module && opts.print) throw cannotPrintEsm();
    } catch (error) {
      return entryFailed(error, 'uncaughtException');
    }
    if (help !== undefined) {
      const { stdout } = globalThis.process as { stdout?: { columns?: number } };
      return terminalProcess.printer()(help.helpText(primordials, help.given, stdout?.columns));
    }
    if (!opts.fromStdin)
      installNodeEvalBuiltinGlobals((builtin) => runner.loader.require(builtin, opts.cwd));
    if (options.check) {
      return afterPreloads(runner.loader, async () =>
        checkNodeSyntax({ module }, await readStdinProgram()).catch((error: unknown) =>
          entryFailed(error, origin),
        ),
      );
    }
    const given = opts.fromStdin ? await readStdinProgram() : opts.source;
    const source = opts.fromStdin || module ? given : nodeEvalSource(given, opts.print);
    // Node's detection for eval source has no CommonJS wrapper: a script that redeclares
    // `module` or `require` stays one.
    const detect =
      opts.esModule === true &&
      !commonJs &&
      options.inputType === undefined &&
      !parsesAsJavaScriptScript(source);
    if (module || (detect && detectJavaScriptKind(undefined, source, true) === 'esm')) {
      return runNodeEvalModule(opts, runner, source);
    }
    // Undefined: the text is JavaScript.
    const preparation = prepareNodeEvalCompiler(source);
    const compiler = preparation === undefined ? undefined : await preparation;
    if (
      detect &&
      isBrokenEsModule(source) &&
      !compiler?.requiresTypeScriptEvalContext(source, parsesAsJavaScriptScript)
    ) {
      return runNodeEvalModule(opts, runner, source);
    }
    // No promise here: `return` of one would ask the program's `Promise.prototype.then`.
    const run = (): undefined => {
      startCpuTime();
      setFatalEvalSource(source);
      setFatalEvalRejection((reason) =>
        projectNodeEvalError(reason, source, 'unhandled', compiler, name),
      );
      let completion: unknown;
      let printCompletion = opts.print;
      try {
        completion = runner.run(source, compiler);
      } catch (error) {
        // ADR-0445: a listener-handled eval throw continues with no `-p` result.
        const outcome = dispatchUncaughtException(error, origin);
        if (outcome.kind === 'exited') throw outcome.signal;
        if (outcome.kind !== 'handled')
          throw projectNodeEvalError(error, source, 'sync', compiler, name);
        printCompletion = false;
      }
      const print = printCompletion ? terminalProcess.printer() : undefined;
      registerNodeEvalDrainLifecycle({
        // At once unless the value is a promise: an `exit()` then ends the Worker inside the call.
        beforeExit: () => {
          if (print === undefined) return;
          if (!followPromise(completion)) return void print(completion);
          return (async () => {
            const options = terminalProcess.printOptions();
            print(await formatNodeEvalPrintValue(completion, options));
          })();
        },
        projectUnhandled: (reason, origin) =>
          projectNodeEvalError(
            reason,
            source,
            origin === 'uncaught-error' ? 'uncaught' : 'unhandled',
            compiler,
            name,
          ),
        terminateUnhandled: (reason) => {
          terminalProcess.writeStderr(
            nodeFatalReportInstalled()
              ? fatalReportText(reason)
              : `${reason instanceof Error ? (reason.stack ?? `${reason.name}: ${reason.message}`) : String(reason)}\n`,
          );
          try {
            const returned = terminalProcess.terminateFatal(reason);
            if (isRiftyProcessExit(returned)) return returned;
            throw new Error(`node eval process.exit(1) returned ${String(returned)}`);
          } catch (error) {
            if (isRiftyProcessExit(error)) return error;
            throw error;
          }
        },
      });
    };
    if (compiler === undefined || commonJs) return afterPreloads(runner.loader, run);
    // Node compiles the text before the preloads run, unless it is told that it is CommonJS.
    origin = 'uncaughtException';
    return run();
  }
  const loaderOptions = {
    cwd: opts.cwd,
    ...(opts.twinSubstitution === undefined ? {} : { twinSubstitution: opts.twinSubstitution }),
  };
  const evalRunner =
    opts.kind === 'worker-eval'
      ? createNodeEvalScriptRunner({
          ...loaderOptions,
          vfs: opts.vfs,
          name: WORKER_EVAL,
          explicitCommonJs: options.inputType === 'commonjs',
          imports: true,
        })
      : undefined;
  const loader =
    opts.kind === 'worker-eval'
      ? (evalRunner as NodeEvalScriptRunner).loader
      : (opts.createLoader ?? createModuleLoader)(opts.vfs, {
          ...loaderOptions,
          // Not an eval Worker's: its source is at no path a guest can write (ADR-0631 §3).
          ...(opts.esmTransformStore === undefined
            ? {}
            : { esmTransformStore: opts.esmTransformStore }),
          ...(opts.precomputedAnalysis === undefined
            ? {}
            : { precomputedAnalysis: opts.precomputedAnalysis }),
        });
  // Use the original resolution. Looking up a failed entry again can retry a download.
  const onEsm = () => {
    origin = 'unhandledRejection';
    refuseInputType();
  };
  startNodeProcessIpc(process);
  let main: NodeMain | undefined;
  let checked: { readonly path: string; readonly source: string } | undefined;
  try {
    requirePreloads(loader, opts.cwd);
    // Found before the `--import` modules run (Node).
    if (opts.kind !== 'worker-eval') {
      if (options.check) checked = readChecked(loader, opts.vfs, opts.entryPath);
      else main = findMain(loader, opts.vfs, opts.entryPath, opts.bin === true);
    }
  } catch (error) {
    return entryFailed(error, 'uncaughtException');
  }
  if (imports && !(await preloaded(loader))) return;
  try {
    if (opts.kind === 'worker-eval') {
      const { source } = opts;
      const { inputType } = options;
      // TODO(backlog: runtime-js/node-cli-typescript-eval-context)
      if (inputType?.endsWith('-typescript'))
        throw new NotImplementedError('runtime-js.node-eval-typescript-context');
      if (inputType === 'module' || (inputType === undefined && isModuleSource(source)))
        throw evalModuleGap();
      // No turn between the preloads and the program unless its compiler is still to load.
      const preparation = prepareNodeEvalCompiler(source);
      const compiler = preparation === undefined ? undefined : await preparation;
      startCpuTime();
      (evalRunner as NodeEvalScriptRunner).run(source, compiler);
      return;
    }
    if (checked !== undefined) {
      if (options.inputType !== undefined) onEsm();
      const { path, source } = checked;
      if (imports) mainByUrl(mainAt(path), loader.resolver, false);
      await checkNodeSyntax({ vfs: linkView(opts.vfs), path }, source);
      return;
    }
    // The ES module loader takes the program now, a CommonJS one too.
    if (imports) onEsm();
    const { specifier, from, launched } = main as NodeMain;
    const { namespace } = await importNodeMain(loader, specifier, from, publishMainModule, onEsm);
    if (launched) await exportedPromise(namespace);
  } catch (err) {
    // A missing entry (`node ./nope.js`) or an uncaught nested-require miss
    // surfaces real Node's `Error: Cannot find module … { code, requireStack }`
    // on the child stderr instead of rifty's ModuleLoadError name + frames
    // (backlog/runtime-js/node-entry-miss-node-shape). All other throws are
    // re-raised unchanged.
    entryFailed(err, origin);
  }
}

/**
 * ES module source: Node's entry evaluated by its ES module loader, so its loop drains from
 * launch (ADR-0594: a stalled top-level await ends there); a shared realm waits for it (§7).
 */
async function runNodeEvalModule(
  opts: RunNodeEvalEntryOptions,
  runner: NodeEvalScriptRunner,
  source: string,
): Promise<void> {
  if (opts.print) {
    return entryFailed(cannotPrintEsm(), 'uncaughtException');
  }
  await afterPreloads(runner.loader, () => {
    startCpuTime();
    const evaluation = runner.importModule(source).then(
      () => {},
      (error: unknown) => entryFailed(error, 'unhandledRejection'),
    );
    return isSharedRealm()
      ? evaluation
      : drainProgramEntry(evaluation, { capMs: Number.POSITIVE_INFINITY, followed: true });
  });
}

/** ADR-0449 §5: `--require` preloads, in order, from the cwd, before the program. */
function requirePreloads(loader: ModuleLoader, cwd: string): void {
  startCpuTime();
  for (const preload of nodeStartupOptions().preloads) requirePreload(loader, preload, cwd);
}

/** The `--import` modules ran. False: one failed and the program handled it; nothing runs after it. */
async function preloaded(loader: ModuleLoader): Promise<boolean> {
  try {
    await importPreloads(loader);
    return true;
  } catch (error) {
    entryFailed(error, 'unhandledRejection');
    return false;
  }
}

/**
 * A program without a file, after the preloads. Its launcher drains the loop once this returns: at the
 * latest when the loop is idle and a preload still waits. One that settles then (in `'beforeExit'`)
 * starts the program under that drain.
 */
function afterPreloads(
  loader: ModuleLoader,
  program: () => Promise<void> | undefined,
): Promise<void> | undefined {
  if (nodeStartupOptions().imports.length === 0) return program();
  let settled = false;
  const loaded = preloaded(loader).finally(() => {
    settled = true;
  });
  return new Promise((resolve, reject) => {
    let left = false;
    void (async () => {
      try {
        if (await loaded) await program();
        resolve();
      } catch (error) {
        if (left) throw error; // An unhandled rejection: the process ends by it.
        reject(error);
      }
    })();
    if (isSharedRealm()) return;
    const drained = drainProgramEntry(
      loaded.then(() => {}),
      { capMs: Number.POSITIVE_INFINITY, released: () => settled, followed: true },
    );
    void drained.then(() => {
      if (settled) return;
      left = true;
      resolve();
    }, reject);
  });
}

interface NodeMain {
  readonly specifier: string;
  readonly from: string;
  /** A `node_modules/.bin` launcher's target: its exported promise is the run's. */
  readonly launched: boolean;
}

/** The program's file, or its launcher's target. With `--import`, Node's `resolveMainPath`. */
function findMain(loader: ModuleLoader, vfs: FsSync, entryPath: string, bin: boolean): NodeMain {
  let specifier = entryPath;
  const launched = bin && !binIsNodeLink(linkView(vfs), entryPath);
  if (launched) {
    const target = parseBinLauncherTarget(utf8.decode(linkView(vfs).readFileBytesSync(entryPath)));
    if (target === null) {
      // Loud, never a silent no-op: the shell resolved a shim we can't launch.
      throw new NotImplementedError(
        'runtime-js.bin-launcher',
        `unrecognized node_modules/.bin launcher shim: ${entryPath}`,
      );
    }
    specifier = target;
  }
  if (nodeStartupOptions().imports.length > 0) {
    try {
      const at = { fromFile: entryPath, esm: false, main: true };
      specifier = loader.resolver.resolve(specifier, at).id;
    } catch {
      // Its import reports it, after the preloads.
    }
  }
  return { specifier, from: entryPath, launched };
}

/** `--check`: the file as it is before the `--import` modules run. */
function readChecked(loader: ModuleLoader, vfs: FsSync, entryPath: string) {
  const { id: path } = loader.resolver.resolve(entryPath, { fromFile: entryPath, esm: false });
  return { path, source: utf8KeepingBom.decode(linkView(vfs).readFileBytesSync(path)) };
}

const cannotPrintEsm = () =>
  nodeError('ERR_EVAL_ESM_CANNOT_PRINT', '--print cannot be used with ESM input');

/** Node's `Module._preloadModules`: a miss names the synthetic `internal/preload` parent. */
function requirePreload(loader: ModuleLoader, preload: string, cwd: string): void {
  try {
    loader.require(preload, cwd);
  } catch (err) {
    if (
      !(err instanceof ModuleLoadError) ||
      err.code !== 'MODULE_NOT_FOUND' ||
      err.specifier !== preload ||
      err.importer !== cwd
    ) {
      throw err;
    }
    throw new ModuleLoadError(
      'MODULE_NOT_FOUND',
      preload,
      `Cannot find module '${preload}'\nRequire stack:\n- internal/preload`,
      'internal/preload',
      ['internal/preload'],
    );
  }
}
