/**
 * `inspector.Session` for a program that measures its own coverage: `Profiler`'s
 * coverage methods, and the three jest posts beside them. Every other method and every event is a
 * named refusal. Part of `node-members.js`.
 */
import { NotImplementedError, loadBuiltin } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../internal/node-validators.ts';
import {
  isCovering,
  startPreciseCoverage,
  stopPreciseCoverage,
  takePreciseCoverage,
} from './profiler.ts';

type Callback = (error: Error | null, result?: object) => void;
type Listener = (...given: unknown[]) => void;
interface Emitter {
  on(name: string | symbol, listener: Listener): this;
  prependListener(name: string | symbol, listener: Listener): this;
}
const ERR_INSPECTOR_COMMAND = nodeError(
  Error,
  'ERR_INSPECTOR_COMMAND',
  (_, code: number, message: string) => `Inspector error ${code}: ${message}`,
);
const ERR_INSPECTOR_NOT_CONNECTED = nodeError(
  Error,
  'ERR_INSPECTOR_NOT_CONNECTED',
  () => 'Session is not connected',
);
const ERR_INSPECTOR_ALREADY_CONNECTED = nodeError(
  Error,
  'ERR_INSPECTOR_ALREADY_CONNECTED',
  () => 'The inspector session is already connected',
);

const seconds = (): number => performance.now() / 1000;
/** V8's: two random 64-bit numbers, one pair for the process. */
let id: string | undefined;
function debuggerId(): string {
  id ??= crypto.getRandomValues(new BigInt64Array(2)).join('.');
  return id;
}

/** No event is ever sent here: a program that listens for one would wait for good. */
function refuseEvent(name: unknown): void {
  if (typeof name === 'string' && (name === 'inspectorNotification' || name.includes('.')))
    throw new NotImplementedError(`inspector.Session.on('${name}')`);
}

function makeSession() {
  const { EventEmitter } = loadBuiltin('events') as { EventEmitter: new () => Emitter };
  return class Session extends EventEmitter {
    #connected = false;
    #profiler = false;
    #measures = false;

    #stop(): void {
      if (this.#measures) stopPreciseCoverage();
      this.#measures = false;
    }
    connect(): void {
      if (this.#connected) throw new ERR_INSPECTOR_ALREADY_CONNECTED();
      this.#connected = true;
    }
    connectToMainThread(): never {
      throw new NotImplementedError('inspector.Session.connectToMainThread');
    }
    disconnect(): void {
      this.#stop();
      this.#connected = this.#profiler = false;
    }
    // `once` and `prependOnceListener` come through these.
    override on(name: string | symbol, listener: Listener): this {
      refuseEvent(name);
      return super.on(name, listener);
    }
    addListener(name: string | symbol, listener: Listener): this {
      return this.on(name, listener);
    }
    override prependListener(name: string | symbol, listener: Listener): this {
      refuseEvent(name);
      return super.prependListener(name, listener);
    }
    post(method: string, params?: object | Callback | null, callback?: Callback): unknown {
      validators.validateString(method, 'method');
      let given = params;
      let done = callback;
      if (!done && typeof given === 'function') {
        done = given as Callback;
        given = null;
      }
      if (given) validators.validateObject(given, 'params');
      if (done && typeof done !== 'function')
        throw new ERR_INVALID_ARG_TYPE('callback', 'function', done);
      if (!this.#connected) throw new ERR_INSPECTOR_NOT_CONNECTED();
      const result = this.#answer(
        method,
        given as { callCount?: boolean; detailed?: boolean } | null,
      );
      if (typeof result === 'string') done?.(new ERR_INSPECTOR_COMMAND(-32000, result));
      else done?.(null, result);
      return undefined;
    }
    /** The result, or V8's refusal. */
    #answer(
      method: string,
      given?: { callCount?: boolean; detailed?: boolean } | null,
    ): object | string {
      switch (method) {
        case 'Profiler.enable':
          this.#profiler = true;
          return {};
        case 'Profiler.disable':
          this.#stop();
          this.#profiler = false;
          return {};
        case 'Profiler.startPreciseCoverage':
          if (!this.#profiler) return 'Profiler is not enabled';
          if (!given?.detailed || !given.callCount)
            throw new NotImplementedError(
              `inspector.Session.post('${method}')`,
              'only with callCount and detailed',
            );
          // V8 counts for each session apart.
          if (isCovering() && !this.#measures)
            throw new NotImplementedError(
              `inspector.Session.post('${method}')`,
              'one session at a time',
            );
          this.#measures = true;
          startPreciseCoverage((globalThis as { process?: object }).process);
          return { timestamp: seconds() };
        case 'Profiler.takePreciseCoverage':
          if (!this.#measures) return 'Precise coverage has not been started.';
          return { result: takePreciseCoverage(), timestamp: seconds() };
        case 'Profiler.stopPreciseCoverage':
          if (!this.#profiler) return 'Profiler is not enabled';
          this.#stop();
          return {};
        case 'Debugger.enable':
          return { debuggerId: debuggerId() };
        case 'Debugger.disable':
        // Nothing is collected: no program can ask the engine to. Counters do not depend on it.
        case 'HeapProfiler.collectGarbage':
          return {};
        default:
          throw new NotImplementedError(`inspector.Session.post('${method}')`);
      }
    }
  };
}
let made: ReturnType<typeof makeSession> | undefined;

/** `inspector`'s class, and `inspector/promises`' over it. */
export function sessionClass(promises: boolean): new () => object {
  made ??= makeSession();
  const Base = made;
  if (!promises) return Base;
  return class Session extends Base {
    override post(method: string, params?: object): Promise<unknown> {
      return new Promise((resolve, reject) =>
        super.post(method, params, (error, result) => (error ? reject(error) : resolve(result))),
      );
    }
  };
}
