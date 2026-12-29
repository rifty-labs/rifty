/** What Node's ES module loader answers for a URL it does not take. */
import { primordials } from '@riftydev/io';
import { nodeError } from '../internal/node-validators.ts';

const { RegExpPrototypeExec: exec } = primordials;

const RangeErrorBase = RangeError as unknown as TypeErrorConstructor;
const ErrorBase = Error as unknown as TypeErrorConstructor;
export const ERR_UNKNOWN_MODULE_FORMAT = nodeError(
  RangeErrorBase,
  'ERR_UNKNOWN_MODULE_FORMAT',
  (_: Error, format: unknown, url: string) => `Unknown module format: ${format} for URL ${url}`,
);
export const ERR_UNSUPPORTED_ESM_URL_SCHEME = nodeError(
  ErrorBase,
  'ERR_UNSUPPORTED_ESM_URL_SCHEME',
  (_: Error, protocol: string) =>
    `Only URLs with a scheme in: ${
      protocol === 'https:' || protocol === 'http:' ? 'file and data' : 'file, data, and node'
    } are supported by the default ESM loader. Received protocol '${protocol}'`,
);
export const ERR_UNSUPPORTED_RESOLVE_REQUEST = nodeError(
  TypeError,
  'ERR_UNSUPPORTED_RESOLVE_REQUEST',
  (self: Error, specifier: string, parent: string) => {
    self.cause = new ERR_INVALID_URL(specifier);
    if (exec(/^\.{0,2}\//, specifier)) Object.assign(self.cause as Error, { base: parent });
    return `Failed to resolve module specifier "${specifier}" from "${parent}": Invalid relative URL or base scheme is not hierarchical.`;
  },
);
/** A name with Node's scheme that is written otherwise. */
export const ERR_UNKNOWN_BUILTIN_MODULE = nodeError(
  ErrorBase,
  'ERR_UNKNOWN_BUILTIN_MODULE',
  (_: Error, name: string) => `No such built-in module: ${name}`,
);
export const ERR_INVALID_URL = nodeError(
  TypeError,
  'ERR_INVALID_URL',
  (self: Error & { input?: string }, input: string) => {
    self.input = input;
    return 'Invalid URL';
  },
);
