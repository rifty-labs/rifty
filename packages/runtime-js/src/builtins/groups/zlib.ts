import type { BuiltinGroup } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import { publicNodeProcess } from '../process-public.ts';
import { processStreams } from '../process-streams.ts';
import zlibModule from '../zlib.ts';

/**
 * `node:zlib`: Node's lib/zlib.js on the wasm engine (ADR-0573). Without it a realm carries neither,
 * nor Node's constants table; its absence (`zlibAbsent`) names the 'zlib' capability.
 */
export const zlibBuiltins: BuiltinGroup = {
  capability: 'zlib',
  builtins: { zlib: () => zlibModule(processStreams(publicNodeProcess()).zlibCore) },
  install() {
    groupHooks.zlib = zlibModule;
  },
};
