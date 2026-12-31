/** Node's reader over the runtime's own parts (ADR-0670). */
import { Buffer, loadBuiltin, primordials } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { getStringWidth } from '@riftydev/io/internal';
import { normalizePath, syncMirror } from '@riftydev/vfs/internal';
import { validators } from '../internal/node-validators.ts';
import {
  URLConstructor,
  fileURLFromResolvedPath,
  fileURLToPathPosix,
} from '../internal/posix-file-url.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import { nodeSourceMapOver } from './from-file.ts';
import type { SourceMapClass, SourceMaps } from './node-source-map.ts';

// Made at load, before a program's globals. A BOM stays in the text.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });
const HostObject = Object;
const bufferFrom = Buffer.from.bind(Buffer);

/** `node:url`'s: a program may have replaced it there. */
function pathToFileURL(path: string): URL {
  const { cwd } = loadBuiltin('process') as { cwd(): string };
  return fileURLFromResolvedPath(normalizePath(path[0] === '/' ? path : `${cwd()}/${path}`));
}

export const openSourceMaps = (exposed: SourceMapClass): SourceMaps =>
  nodeSourceMapOver({
    primordials,
    Object: HostObject,
    Buffer: {
      from(data, encoding) {
        const bytes = bufferFrom(data, encoding);
        return { toString: () => utf8.decode(bytes) };
      },
    },
    kIsNodeError,
    readText: (path, tree) =>
      utf8.decode(tree === undefined ? syncMirror().readFileBytesSync(path) : tree(path)),
    getStringWidth,
    validators,
    URLConstructor,
    pathToFileURL,
    fileURLToPath: fileURLToPathPosix,
    covers: coverage.process !== undefined,
    exposed,
  });
