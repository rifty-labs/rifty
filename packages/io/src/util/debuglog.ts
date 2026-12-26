import { format } from '../repl/inspect.ts';

interface DebugProcess {
  env: { NODE_DEBUG?: string };
  pid: number;
  stderr: { write(text: string): unknown };
}

let activeProcess: (() => DebugProcess) | undefined;

// Without runtime-js a logger first resolved here sees NODE_DEBUG as unset.
export function bindDebugProcess(read: () => DebugProcess): void {
  activeProcess = read;
}

/**
 * A `util.debuglog` debug function: callable with printf-style args, carrying a
 * lazily-resolved `enabled` reflecting whether `NODE_DEBUG` selected the
 * section. Disabled = no-op; enabled writes `SECTION PID: <formatted>\n` to
 * stderr (matching Node).
 */
export interface DebugLogFunction {
  (...args: unknown[]): void;
  readonly enabled: boolean;
}

/**
 * Resolve `NODE_DEBUG` against a section name. The value is a comma/space
 * separated list of section globs (`*` = any run of chars), matched
 * case-insensitively — mirrors Node's `lib/internal/util/debuglog.js`.
 */
function debuglogEnabledFor(section: string): boolean {
  const raw = activeProcess?.().env.NODE_DEBUG;
  if (!raw) return false;
  const target = section.toUpperCase();
  for (const token of raw.split(/[ ,]+/)) {
    if (token.length === 0) continue;
    // Glob to RegExp; only `*` is special in Node.
    const pattern = token
      .toUpperCase()
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*');
    if (new RegExp(`^${pattern}$`).test(target)) return true;
  }
  return false;
}

/**
 * `util.debuglog(section[, callback])` — lazily-initialised, env-gated debug
 * logger. Faithful to Node:
 * - returns a callable with an `enabled` getter (resolved against `NODE_DEBUG`
 *   on first read, then memoised),
 * - the optional `callback` fires once on the FIRST call (not at creation),
 *   receiving the resolved debug function,
 * - disabled = no-op; enabled writes
 *   `SECTION PID: <util.format(...args)>\n` to `process.stderr`.
 */
export function debuglog(
  section: string,
  callback?: (fn: DebugLogFunction) => void,
): DebugLogFunction {
  const upper = section.toUpperCase();
  let enabled: boolean | undefined;
  let initialized = false;

  const resolveEnabled = (): boolean => {
    if (enabled === undefined) enabled = debuglogEnabledFor(section);
    return enabled;
  };

  const logger = ((...args: unknown[]): void => {
    if (!initialized) {
      initialized = true;
      const on = resolveEnabled();
      if (typeof callback === 'function') callback(logger);
      if (!on) return;
    } else if (!resolveEnabled()) {
      return;
    }
    const [fmt, ...rest] = args;
    const proc = activeProcess?.();
    proc?.stderr.write(`${upper} ${proc.pid}: ${format(fmt, ...rest)}\n`);
  }) as DebugLogFunction;

  Object.defineProperty(logger, 'enabled', {
    enumerable: true,
    configurable: true,
    get: resolveEnabled,
  });

  return logger;
}

/** `util.debug` is an alias of `util.debuglog`. */
export const debug = debuglog;
