/** What a specifier that names no file is, in Node v24.16.0's two shapes. */
import { nodeError } from '../internal/node-validators.ts';
import { fileURLFromResolvedPath } from '../internal/posix-file-url.ts';

/** What a `Require stack` reads of a module. */
export interface Requirer {
  readonly id?: string | undefined;
  readonly filename?: string | null | undefined;
}
/**
 * Node's `requireStack`: the module that asks, the one it was made with, and so on. `parentOf` is
 * Node's slot (`moduleParentOf`): an object no `Module` made, nor `parent`'s setter, has none.
 */
export function requireStackOf(
  requirer: unknown,
  parentOf: (module: unknown) => unknown,
): string[] {
  const stack: string[] = [];
  for (let cursor = requirer; cursor; cursor = parentOf(cursor))
    stack.push(((cursor as Requirer).filename || (cursor as Requirer).id) as string);
  return stack;
}
/** Node's text of a miss. */
export const cannotFind = (request: string, stack: readonly string[]): string =>
  `Cannot find module '${request}'${stack.length > 0 ? '\nRequire stack:\n- ' : ''}${stack.join('\n- ')}`;

const importError = (code: string, text: (subject: string, importer: string) => string) =>
  nodeError(
    Error as unknown as TypeErrorConstructor,
    code,
    (self: Error, subject: string, importer: string, withUrl: boolean) => {
      if (withUrl) (self as Error & { url?: string }).url = fileURLFromResolvedPath(subject).href;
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

/** Node `tryPackage`: a package whose `main` names no file, nor has `index`, ends `require`'s search. */
export function mainNotFound(main: string, packageDir: string, request: string): Error {
  const error = new Error(
    `Cannot find module '${main}'. Please verify that the package.json has a valid "main" entry`,
  ) as Error & { code: string; path: string; requestPath: string };
  error.code = 'MODULE_NOT_FOUND';
  error.path = `${packageDir}/package.json`;
  error.requestPath = request;
  return error;
}
