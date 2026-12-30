/** `.env` files as Node 24 reads them: `util.parseEnv`, `process.loadEnvFile`, `node --env-file`. */
import type { FsSync } from '@riftydev/vfs';
import { VfsError, isAbsolute, joinPath, linkView } from '@riftydev/vfs/internal';
import { nodeOptionsFile } from '../internal/node-options/index.ts';
import { invalidArgType } from '../internal/node-received.ts';
import { isNodeUrl } from '../internal/posix-file-url.ts';
import { fsError } from './fs-errors.ts';
import { type PathLike, pathToString } from './fs-path-like.ts';
import { syncMirror } from './fs-sync-mirror.ts';

type Environment = Record<string, string | undefined>;

/** Node 24's `util.parseEnv`; the parser is in `node-options.js`, which `--env-file` reads anyway. */
export function parseEnv(input: unknown): Record<string, string> {
  if (typeof input !== 'string')
    throw invalidArgType('"content" argument', 'of type string', input);
  return nodeOptionsFile().parseEnv(input);
}

const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

function readEnvFile(vfs: FsSync, cwd: string, path: string): Record<string, string> {
  if (path === '') throw new VfsError('ENOENT', path);
  const absolute = isAbsolute(path) ? path : joinPath(cwd, path);
  return parseEnv(utf8.decode(linkView(vfs).readFileBytesSync(absolute)));
}

/** What the environment already has stays, empty or not. */
export function assignMissing(env: Environment, values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) if (!Object.hasOwn(env, key)) env[key] = value;
}

/** Node 24's `process.loadEnvFile`: `.env` by default. */
export function envFileLoader(process: { readonly env: Environment; cwd(): string }) {
  return function loadEnvFile(...[path]: unknown[]): void {
    load(process.env, process.cwd(), path);
  };
}

function load(env: Environment, cwd: string, given: unknown): void {
  if (given != null && typeof given !== 'string' && !(given instanceof Uint8Array)) {
    if (!isNodeUrl(given))
      throw invalidArgType(
        '"path" argument',
        'of type string or an instance of Buffer or URL',
        given,
      );
  }
  const path = given == null ? '.env' : pathToString(given as PathLike);
  let values: Record<string, string>;
  try {
    values = readEnvFile(syncMirror(), cwd, path);
  } catch (error) {
    if (!(error instanceof VfsError)) throw error;
    if (error.code !== 'EISDIR') throw fsError(error.code, path, 'open');
    throw Object.assign(new TypeError(`Contents of '${path}' should be a valid string.`), {
      code: 'ERR_INVALID_ARG_TYPE',
    });
  }
  assignMissing(env, values);
}

/**
 * `node --env-file=…` / `--env-file-if-exists=…` (`Dotenv::GetDataFromArgs`): Node looks for them
 * in the whole argv up to `--`, a program's own arguments included, before it parses any option.
 * A later file wins over an earlier one. A string is what Node writes before it exits 9.
 */
export function readStartupEnvFiles(
  vfs: FsSync,
  cwd: string,
  args: readonly string[],
  warn: (text: string) => void,
): Record<string, string> | string {
  const values: Record<string, string> = {};
  for (let index = 0; index < args.length; index++) {
    const token = args[index] as string;
    if (token === '--') break;
    const match = /^--env-file(-if-exists)?(?:=(.*))?$/su.exec(token);
    if (match === null) continue;
    const path = match[2] ?? args[++index];
    if (path === undefined) break;
    try {
      Object.assign(values, readEnvFile(vfs, cwd, path));
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      if (error.code === 'EISDIR') return `node: ${path}: invalid format\n`;
      if (match[1] === undefined) return `node: ${path}: not found\n`;
      warn(`${path} not found. Continuing without it.\n`);
    }
  }
  return values;
}
