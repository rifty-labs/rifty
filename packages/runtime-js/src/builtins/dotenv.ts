/** `.env` files as Node 24 reads them: `util.parseEnv`, `process.loadEnvFile`, `node --env-file`. */
import { utilInvalidArgType as invalidArgType } from '@riftydev/io/internal';
import type { FsSync } from '@riftydev/vfs';
import { VfsError, isAbsolute, joinPath, linkView } from '@riftydev/vfs/internal';
import { invalidArgType as invalidPath } from '../internal/node-received.ts';
import { isNodeUrl } from '../internal/posix-file-url.ts';
import { fsError } from './fs-errors.ts';
import { type PathLike, pathToString } from './fs-path-like.ts';
import { syncMirror } from './fs-sync-mirror.ts';

type Environment = Record<string, string | undefined>;

function isDotEnvSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n';
}

function trimDotEnvSpaces(input: string): string {
  let start = 0;
  while (start < input.length && isDotEnvSpace(input.charAt(start))) start++;
  let end = input.length;
  while (end > start && isDotEnvSpace(input.charAt(end - 1))) end--;
  return input.slice(start, end);
}

function firstDotEnvSeparator(content: string): number {
  const equals = content.indexOf('=');
  const newline = content.indexOf('\n');
  if (equals === -1) return newline;
  if (newline === -1) return equals;
  return Math.min(equals, newline);
}

function compareBytes(left: Uint8Array, right: Uint8Array): number {
  const sharedLength = Math.min(left.length, right.length);
  for (let i = 0; i < sharedLength; i++) {
    const leftByte = left[i]!;
    const rightByte = right[i]!;
    if (leftByte !== rightByte) return leftByte - rightByte;
  }
  return left.length - right.length;
}

/** Node's `.env` parser, matching `src/node_dotenv.cc` in Node 24. */
export function parseEnv(input: unknown): Record<string, string> {
  if (typeof input !== 'string') throw invalidArgType('content', 'string', input);

  const encoder = new globalThis.TextEncoder();
  const decoder = new globalThis.TextDecoder('utf-8', { ignoreBOM: true });
  let content = trimDotEnvSpaces(decoder.decode(encoder.encode(input)).replaceAll('\r', ''));
  const store = new Map<string, string>();

  while (content.length > 0) {
    if (content[0] === '\n' || content[0] === '#') {
      const newline = content.indexOf('\n');
      content = newline === -1 ? '' : content.slice(newline + 1);
      continue;
    }

    const separator = firstDotEnvSeparator(content);
    if (separator === -1 || content[separator] === '\n') {
      if (separator === -1) break;
      content = trimDotEnvSpaces(content.slice(separator + 1));
      continue;
    }

    let key = trimDotEnvSpaces(content.slice(0, separator));
    content = content.slice(separator + 1);
    if (content.length === 0 || content[0] === '\n') {
      store.set(key, '');
      continue;
    }

    content = trimDotEnvSpaces(content);
    if (key.length === 0) continue;
    if (key.startsWith('export ')) key = trimDotEnvSpaces(key.slice(7));
    if (content.length === 0) {
      store.set(key, '');
      break;
    }

    if (content[0] === '"') {
      const closingQuote = content.indexOf('"', 1);
      if (closingQuote !== -1) {
        const value = content.slice(1, closingQuote).replaceAll('\\n', '\n');
        store.set(key, value);
        const newline = content.indexOf('\n', closingQuote + 1);
        content = newline === -1 ? '' : content.slice(newline + 1);
        continue;
      }
    }

    if (content[0] === "'" || content[0] === '"' || content[0] === '`') {
      const closingQuote = content.indexOf(content[0], 1);
      if (closingQuote === -1) {
        const newline = content.indexOf('\n');
        if (newline === -1) {
          store.set(key, content);
          break;
        }
        store.set(key, content.slice(0, newline));
        content = content.slice(newline + 1);
      } else {
        store.set(key, content.slice(1, closingQuote));
        const newline = content.indexOf('\n', closingQuote + 1);
        content = newline === -1 ? '' : content.slice(newline + 1);
        continue;
      }
    } else {
      const newline = content.indexOf('\n');
      const line = newline === -1 ? content : content.slice(0, newline);
      const hash = line.indexOf('#');
      const value = trimDotEnvSpaces(hash === -1 ? line : line.slice(0, hash));
      store.set(key, value);
      content = newline === -1 ? '' : content.slice(newline + 1);
    }
    content = trimDotEnvSpaces(content);
  }

  const entries = [...store].map(([key, value]) => ({ key, value, bytes: encoder.encode(key) }));
  entries.sort((left, right) => compareBytes(left.bytes, right.bytes));
  const result: Record<string, string> = {};
  for (const { key, value } of entries) result[key] = value;
  return result;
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
      throw invalidPath('"path" argument', 'of type string or an instance of Buffer or URL', given);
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
