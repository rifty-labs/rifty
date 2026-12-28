import { startCpuTime } from '@riftydev/io/internal';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { noteRejection } from '../internal/throw-place.ts';
import type { ModuleLoader } from '../module-loader/loader.ts';
import type { NamespaceBox } from '../module-loader/namespace-box.ts';
import type { CjsModule } from '../module-loader/registry.ts';
import { markFatalDecorated } from './fatal-report.ts';
import { dispatchUncaughtException, terminateFatal } from './process-lifecycle-events.ts';

const reflectDefinePropertyPrimordial = Reflect.defineProperty;

/** Node Module._load(isMain): `process.mainModule` is a plain own data property. */
export function publishMainModule(module: object | undefined): void {
  const process = (globalThis as { process?: object }).process;
  if (process === undefined) return;
  reflectDefinePropertyPrimordial(process, 'mainModule', {
    value: module,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

export function nodeError(code: string, message: string): Error {
  const error = Object.assign(new Error(message), { stack: `Error [${code}]: ${message}`, code });
  markFatalDecorated(error);
  return error;
}

/** Node's ES module resolver refuses the main one under `--input-type`; a CommonJS main never meets it. */
export function refuseInputType(): void {
  if (nodeStartupOptions().inputType === undefined) return;
  throw nodeError(
    'ERR_INPUT_TYPE_NOT_ALLOWED',
    '--input-type can only be used with string input via --eval, --print, or STDIN',
  );
}

/** Node `runEntryPointWithESMLoader`: the `--import` modules, one after another, from the cwd as it is now. */
export async function importPreloads(loader: ModuleLoader): Promise<void> {
  const cwd = (globalThis.process as { cwd(): string }).cwd();
  const from = cwd === '/' ? cwd : `${cwd}/`;
  for (const specifier of nodeStartupOptions().imports) {
    startCpuTime();
    await loader.import(specifier, from);
  }
}

/** The same for an ES module main guest code started; its failure is the process's. */
export async function runEsmMain(
  loader: ModuleLoader,
  importMain: () => Promise<unknown>,
): Promise<void> {
  try {
    // Refused as a rejection: Node reports it after `runMain` returned.
    const { imports, inputType } = nodeStartupOptions();
    const refused = inputType !== undefined;
    if (imports.length > 0) await importPreloads(loader);
    startCpuTime();
    await (async () => (refused ? refuseInputType() : importMain()))();
  } catch (error) {
    noteRejection(error);
    const outcome = dispatchUncaughtException(error, 'unhandledRejection');
    if (outcome.kind === 'handled') return;
    // The realm's rejection trap settles the run with the exit signal.
    throw outcome.kind === 'exited' ? outcome.signal : (terminateFatal(error) ?? error);
  }
}

type NodeMainImport = (
  specifier: string,
  from: string,
  onMain: (module: CjsModule) => void,
  onEsm?: () => void,
  onThrow?: (error: unknown) => void,
) => Promise<NamespaceBox>;
export const nodeMainImports = new WeakMap<ModuleLoader, NodeMainImport>();

/**
 * Node `executeUserEntryPoint`: import `specifier` as the process's main. A
 * CommonJS entry becomes Node's main module (`require.main`, `id` '.', parent
 * null; `onMain` publishes `process.mainModule` before it runs). `onThrow`: its throw, told at once,
 * before the ticks and promise jobs it queued; the promise is rejected with it too.
 */
export function importNodeMain(
  loader: ModuleLoader,
  specifier: string,
  from: string,
  onMain: (module: CjsModule) => void,
  onEsm?: () => void,
  onThrow?: (error: unknown) => void,
): Promise<NamespaceBox> {
  const run = nodeMainImports.get(loader);
  if (run === undefined) throw new TypeError('importNodeMain needs a createModuleLoader loader');
  startCpuTime();
  return run(specifier, from, onMain, onEsm, onThrow);
}
