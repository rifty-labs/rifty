/** `net`'s address classes: `sockets.ts` and Node's own files, one file their first use reads (ADR-0640). */
import { type NetAddresses, nodeInternals, primordials } from '@riftydev/io';
import { markAsUncloneable } from '../../internal/clone-marks.ts';
import { inspect } from '../util.ts';
import { nodeSocketsOver } from './from-file.ts';

let loaded: NetAddresses | undefined;
export function netAddressClasses(): NetAddresses {
  // What the file takes from the bundle: `HOST` of the generator names each one's module.
  loaded ??= nodeSocketsOver({
    primordials,
    nodeInternals,
    markAsUncloneable,
    inspect,
  }) as NetAddresses;
  return loaded;
}
