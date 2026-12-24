export type ModuleLoadErrorCode =
  | 'MODULE_NOT_FOUND'
  | 'ERR_PACKAGE_PATH_NOT_EXPORTED'
  | 'ERR_REQUIRE_ASYNC_MODULE'
  | 'ERR_REQUIRE_CYCLE_MODULE'
  | 'ERR_REQUIRE_ESM_RACE_CONDITION'
  | 'INVALID_PACKAGE_TARGET'
  | 'UNSUPPORTED_PROTOCOL'
  | 'CIRCULAR_NAMED_IMPORT'
  | 'SYNTAX_ERROR'
  | 'TSCONFIG_NOT_READY'
  | 'TSCONFIG_READ_ERROR'
  | 'TSCONFIG_PARSE_ERROR';

export class ModuleLoadError extends Error {
  declare readonly code: ModuleLoadErrorCode;
  declare readonly specifier: string;
  declare readonly importer?: string;
  /**
   * Node-faithful `MODULE_NOT_FOUND` require-stack: the chain of requiring
   * modules (Node lists the immediate requirer first), EMPTY for a top-level
   * entry miss (the entry has no requirer). Set only by the file-resolution
   * MODULE_NOT_FOUND path so `err.requireStack` matches Node's; absent on other
   * codes. Deeper ancestors collapse to the immediate requirer (the resolver
   * sees only `importer`) — see docs/public/compat/process.md.
   */
  declare readonly requireStack?: readonly string[];

  constructor(
    code: ModuleLoadErrorCode,
    specifier: string,
    message: string,
    importer?: string,
    requireStack?: readonly string[],
  ) {
    super(message);
    // Codes Node raises too: the guest sees Node's plain `Error`, loader-only fields hidden.
    const internal = code.startsWith('ERR_REQUIRE_');
    const nodeShaped = internal || (code === 'MODULE_NOT_FOUND' && requireStack !== undefined);
    const hidden = (key: string, value: unknown) =>
      Object.defineProperty(this, key, {
        value,
        enumerable: !nodeShaped,
        configurable: true,
        writable: true,
      });
    if (!nodeShaped) this.name = 'ModuleLoadError';
    else hidden('constructor', Error);
    if (internal) {
      // Node's `captureLargerStackTrace`: the code is in the stack's head only. No class here names
      // itself: a bundler would rename it `_ModuleLoadError`.
      hidden('name', `Error [${code}]`);
      Error.captureStackTrace(this, new.target);
      // The first read formats it: before the name goes.
      Reflect.get(this, 'stack');
      Reflect.deleteProperty(this, 'name');
      hidden('toString', () => `${this.name} [${code}]: ${this.message}`);
    }
    this.code = code;
    hidden('specifier', specifier);
    if (importer !== undefined) hidden('importer', importer);
    if (requireStack !== undefined) this.requireStack = requireStack;
  }
}
