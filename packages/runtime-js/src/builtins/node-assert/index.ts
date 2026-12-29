/** `require('assert')`: Node's own files, one file its first load reads (ADR-0640). */
import { nodeInternals, primordials } from '@riftydev/io';
import { Parser } from 'acorn';
import { errorPlace, scriptText } from '../../internal/error-stack-hook.ts';
import { findSourceMap, getSourceLine, getSourceMapsSupport } from '../../source-maps/index.ts';
import { comparisons } from '../deep-equal/bindings.ts';
import { publicNodeProcess } from '../process-public.ts';
import { getColorDepth } from '../tty-colors.ts';
import { types } from '../util-types.ts';
import { inspect } from '../util.ts';
import { nodeAssertOver } from './from-file.ts';
import type { AssertHost, AssertModule } from './node-assert.ts';

// Taken at load, before a program's globals.
const HostObject = Object;

let files: ((id: string) => unknown) | undefined;

/** A module of the file by Node's id. A failure is not kept: the next `require` reads again. */
export function nodeAssertFile(id: string): unknown {
  files ??= nodeAssertOver({
    primordials,
    Object: HostObject,
    process: publicNodeProcess as unknown as AssertHost['process'],
    nodeInternals,
    inspect,
    types,
    comparisons,
    Parser,
    getColorDepth: () => getColorDepth(),
    errorPlace,
    scriptText,
    sourceMaps: { getSourceMapsSupport, findSourceMap, getSourceLine },
  });
  return files(id);
}

export const nodeAssert = (): AssertModule => nodeAssertFile('assert') as AssertModule;
