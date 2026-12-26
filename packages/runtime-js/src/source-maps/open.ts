/** Node's reader over the runtime's own parts (ADR-0670). */
import { loadBuiltin, primordials } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { syncMirror } from '@riftydev/vfs/internal';
import { parse } from 'acorn';
import { validators } from '../internal/node-validators.ts';
import { URLConstructor } from '../internal/posix-file-url.ts';
import { nodeSourceMapOver } from './from-file.ts';
import type { SourceMapHost, SourceMaps } from './node-source-map.ts';

// A BOM stays in the text. Made at load, before a program's globals.
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

// `loadBuiltin`: the fatal report, which `buffer` and `url` evaluate after, reads this module.
export const openSourceMaps = (exposed: SourceMapHost['exposed']): SourceMaps =>
  nodeSourceMapOver({
    primordials,
    loadBuiltin,
    kIsNodeError,
    readText: (path) => utf8.decode(syncMirror().readFileBytesSync(path)),
    validators,
    URLConstructor,
    parse,
    exposed,
  });
