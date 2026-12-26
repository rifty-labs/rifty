/** Node's reader over the runtime's own parts (ADR-0670). */
import { loadBuiltin, primordials } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { normalizePath, syncMirror } from '@riftydev/vfs/internal';
import { parse } from 'acorn';
import { validators } from '../internal/node-validators.ts';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
} from '../internal/posix-file-url.ts';
import { nodeSourceMapOver } from './from-file.ts';
import type { SourceMapClass, SourceMaps } from './node-source-map.ts';

// Made at load, before a program's globals. A BOM stays in the text.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const HostObject = Object;

/** `node:url`'s: a program may have replaced it there. */
function pathToFileURL(path: string): URL {
  const { cwd } = loadBuiltin('process') as { cwd(): string };
  return fileURLFromResolvedPath(normalizePath(path[0] === '/' ? path : `${cwd()}/${path}`));
}

export const openSourceMaps = (exposed: SourceMapClass): SourceMaps =>
  nodeSourceMapOver({
    primordials,
    Object: HostObject,
    // `loadBuiltin`: the fatal report, which `buffer` evaluates after, reads this module.
    buffer: loadBuiltin('buffer') as object,
    kIsNodeError,
    readText: (path) => utf8.decode(syncMirror().readFileBytesSync(path)),
    validators,
    URLConstructor,
    pathToFileURL,
    fileURLToPath: fileURLToPathPosix,
    parse,
    exposed,
  });
