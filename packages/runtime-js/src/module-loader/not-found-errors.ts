/** What a specifier that names no file is, in Node v24.16.0's two shapes. */
import { nodeError } from '../internal/node-validators.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';
import { ModuleLoadError } from './errors.ts';

/**
 * `require()` that finds nothing, and an entry that is not there (Node runs it through its CommonJS
 * loader, `requireStack: []`): `loader.import(entryPath, entryPath)` names itself. Deeper ancestors
 * collapse to the immediate requirer (compat note).
 */
export function requireNotFound(
  specifier: string,
  fromFile: string,
  entry: boolean,
): ModuleLoadError {
  return new ModuleLoadError(
    'MODULE_NOT_FOUND',
    specifier,
    `Cannot find module '${specifier}'${entry ? '' : `\nRequire stack:\n- ${fromFile}`}`,
    fromFile,
    entry ? [] : [fromFile],
  );
}

/** `suffix`: of a missing file's URL, its query and hash; a missing package has no `url`. */
const importError = (code: string, text: (subject: string, importer: string) => string) =>
  nodeError(
    Error as unknown as TypeErrorConstructor,
    code,
    (self: Error, subject: string, importer: string, suffix?: string) => {
      if (suffix !== undefined)
        (self as Error & { url?: string }).url = fileURLFromResolvedPath(subject).href + suffix;
      return text(subject, importer);
    },
  );
export const ERR_MODULE_NOT_FOUND = importError(
  'ERR_MODULE_NOT_FOUND',
  (path, importer) => `Cannot find module '${path}' imported from ${importer}`,
);
export const ERR_PACKAGE_NOT_FOUND = importError(
  'ERR_MODULE_NOT_FOUND',
  (name, importer) => `Cannot find package '${name}' imported from ${importer}`,
);
export const ERR_UNSUPPORTED_DIR_IMPORT = importError(
  'ERR_UNSUPPORTED_DIR_IMPORT',
  (path, importer) =>
    `Directory import '${path}' is not supported resolving ES modules imported from ${importer}`,
);

export const ERR_UNSUPPORTED_ESM_URL_SCHEME = nodeError(
  Error as unknown as TypeErrorConstructor,
  'ERR_UNSUPPORTED_ESM_URL_SCHEME',
  (_: Error, protocol: string) =>
    `Only URLs with a scheme in: ${
      protocol === 'https:' || protocol === 'http:' ? 'file and data' : 'file, data, and node'
    } are supported by the default ESM loader. Received protocol '${protocol}'`,
);

/** What `import` would load, as its URL: a file that is not there has its URL; any other error is thrown. */
export function missingUrl(error: unknown): string {
  const { code, url } = (error ?? {}) as { code?: unknown; url?: unknown };
  const missing = code === 'ERR_MODULE_NOT_FOUND' || code === 'ERR_UNSUPPORTED_DIR_IMPORT';
  if (missing && typeof url === 'string') return url;
  throw error;
}
