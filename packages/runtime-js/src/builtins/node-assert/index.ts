/** `require('assert')`: Node's own files, one file its first load reads (ADR-0640). */
import { nodeInternals, primordials } from '@riftydev/io';
import { syncMirror } from '@riftydev/vfs/internal';
import { Parser } from 'acorn';
import { errorPlace, scriptText } from '../../internal/error-stack-hook.ts';
import { findSourceMap, getSourceLine, getSourceMapsSupport } from '../../source-maps/index.ts';
import { isDeepEqual, isDeepStrictEqual, isPartialStrictEqual } from '../deep-equal/bindings.ts';
import { publicNodeProcess } from '../process-public.ts';
import { getColorDepth } from '../tty-colors.ts';
import { types } from '../util-types.ts';
import { inspect } from '../util.ts';
import { nodeAssertOver } from './from-file.ts';
import type { AssertHost, AssertModule } from './node-assert.ts';

// Made at load, before a program's globals.
const utf8 = new TextDecoder();
const HostObject = Object;

let loaded: AssertModule | undefined;

/** A failure is not kept: the next `require` reads again. */
export function nodeAssert(): AssertModule {
  loaded ??= nodeAssertOver({
    primordials,
    Object: HostObject,
    process: publicNodeProcess as unknown as AssertHost['process'],
    nodeInternals,
    inspect,
    types,
    comparisons: { isDeepEqual, isDeepStrictEqual, isPartialStrictEqual },
    Parser,
    getColorDepth: () => getColorDepth(),
    errorPlace,
    scriptText: (url) =>
      scriptText(url, (file) => utf8.decode(syncMirror().readFileBytesSync(file))),
    sourceMaps: { getSourceMapsSupport, findSourceMap, getSourceLine },
  });
  return loaded;
}
