/** A thrown value or rejection reason as text without running guest code (ADR-0445). */
const objectGetPrototypeOf = Object.getPrototypeOf;
const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const objectHasOwn = Object.hasOwn;
const reflectApply = Reflect.apply;
const arrayIsArray = Array.isArray;
const functionToString = Function.prototype.toString;
const symbolToString = Symbol.prototype.toString;
const bigintToString = BigInt.prototype.toString;
const objectPrototypeToString = Object.prototype.toString;
const errorPrototypeToString = Error.prototype.toString;
const dateGetTime = Date.prototype.getTime;
const regexpSourceGetter = objectGetOwnPropertyDescriptor(RegExp.prototype, 'source')?.get;

export function isErrorLike(value: unknown): boolean {
  return typeof value === 'object' && value !== null && objectHasOwn(value, 'stack');
}

const UNHANDLED_REJECTION_PREFIX =
  'This error originated either by throwing inside of an async function without a catch block, ' +
  'or by rejecting a promise which was not handled with .catch(). The promise rejected with the ' +
  'reason ';

/** Node v24 `lib/internal/process/promises.js` `UnhandledPromiseRejection`. */
export class UnhandledPromiseRejection extends Error {
  code = 'ERR_UNHANDLED_REJECTION';
  override name = 'UnhandledPromiseRejection';
  constructor(reason: unknown) {
    super(`${UNHANDLED_REJECTION_PREFIX}"${noSideEffectsToString(reason)}".`);
  }
}

const UNHANDLED_WARNING =
  'Unhandled promise rejection. This error originated either by throwing inside of an async ' +
  'function without a catch block, or by rejecting a promise which was not handled with ' +
  '.catch(). To terminate the node process on unhandled promise rejection, use the CLI flag ' +
  '`--unhandled-rejections=strict` (see ' +
  'https://nodejs.org/api/cli.html#cli_unhandled_rejections_mode). ';

/** Node v24 `UnhandledPromiseRejectionWarning`: its frames are the reason's. */
class UnhandledPromiseRejectionWarning extends Error {
  override name = 'UnhandledPromiseRejectionWarning';
  constructor(id: number) {
    super(`${UNHANDLED_WARNING}(rejection id: ${id})`);
    this.stack = `${this.name}: ${this.message}`;
  }
}

/** Node `emitUnhandledRejectionWarning`: the reason, then what became of it. */
export function warnOfRejection(
  process: { emitWarning(warning: unknown, type?: string): void },
  reason: unknown,
  id: number,
): void {
  const warning = new UnhandledPromiseRejectionWarning(id);
  const tellText = () => process.emitWarning(noSideEffectsToString(reason), warning.name);
  try {
    if (isErrorLike(reason)) {
      const { stack } = reason as Error;
      warning.stack = stack;
      process.emitWarning(stack, warning.name);
    } else tellText();
  } catch {
    try {
      tellText();
    } catch {
      // Node ignores it.
    }
  }
  process.emitWarning(warning);
}

/** `[[Get]]` restricted to data properties: accessors and proxies are never run. */
function dataProperty(value: object, key: PropertyKey): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = objectGetOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) return 'value' in descriptor ? descriptor.value : undefined;
    current = objectGetPrototypeOf(current) as object | null;
  }
  return undefined;
}

function brandChecks(value: object, method: ((...args: never[]) => unknown) | undefined): boolean {
  if (method === undefined) return false;
  try {
    reflectApply(method, value, []);
    return true;
  } catch {
    return false;
  }
}

/** V8 `JSReceiver::class_name` for the builtins a reason can plausibly be. */
function builtinTag(value: object): string {
  if (arrayIsArray(value)) return 'Array';
  if (brandChecks(value, dateGetTime)) return 'Date';
  if (brandChecks(value, regexpSourceGetter)) return 'RegExp';
  return 'Object';
}

function errorToString(value: object): string {
  const name = dataProperty(value, 'name');
  const message = dataProperty(value, 'message');
  const nameText = typeof name === 'string' ? name : '';
  const messageText = typeof message === 'string' ? message : '';
  if (nameText === '') return messageText;
  if (messageText === '') return nameText;
  return `${nameText}: ${messageText}`;
}

/** V8 `Object::NoSideEffectsToString` (Node's rejection-reason rendering). */
export function noSideEffectsToString(value: unknown): string {
  if (typeof value === 'symbol') return reflectApply(symbolToString, value, []) as string;
  if (typeof value === 'bigint') return reflectApply(bigintToString, value, []) as string;
  if (typeof value === 'function') {
    const source = reflectApply(functionToString, value, []) as string;
    return source.length > 128
      ? `${source.slice(0, 111)}...<omitted>...${source.slice(source.length - 2)}`
      : source;
  }
  if (typeof value !== 'object' || value === null) return String(value);
  const toString = dataProperty(value, 'toString');
  if (toString === errorPrototypeToString) return errorToString(value);
  if (toString === objectPrototypeToString) {
    const ctor = dataProperty(value, 'constructor');
    if (typeof ctor === 'function') {
      const name = objectGetOwnPropertyDescriptor(ctor, 'name')?.value;
      if (typeof name === 'string' && name !== '') return `#<${name}>`;
    }
  }
  const tag = dataProperty(value, Symbol.toStringTag);
  return `[object ${typeof tag === 'string' ? tag : builtinTag(value)}]`;
}
