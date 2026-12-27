/**
 * `net.BlockList` and `net.SocketAddress`: Node v24.16.0's own `lib/internal/blocklist.js` and
 * `socketaddress.js` over `block-list.ts`. This file, what is beside it and Node's are `node-sockets.js`
 * (`tools/publishing/generate-node-sockets.mjs`); `index.ts` reads it.
 */
import { markTransferMode, nodeInternals, primordials } from '@riftydev/io';
import { markAsUncloneable } from '../../internal/clone-marks.ts';
import { URLConstructor } from '../../internal/posix-file-url.ts';
import { inspect } from '../util.ts';
import { AF_INET, AF_INET6, AddressHandle, BlockListHandle } from './block-list.ts';
import createNodeSockets from './generated/lib-sockets.js';

const HostSymbol = primordials.Symbol as SymbolConstructor;
const errors = nodeInternals('internal/errors') as {
  codes: Record<string, new (...args: unknown[]) => Error>;
};
const { ERR_INVALID_ARG_TYPE, ERR_SOCKET_BAD_PORT } = errors.codes as Record<
  'ERR_INVALID_ARG_TYPE' | 'ERR_SOCKET_BAD_PORT',
  new (
    ...args: unknown[]
  ) => Error
>;

const MODULES: Readonly<Record<string, unknown>> = {
  'internal/errors': errors,
  'internal/url': { URLParse: (text: string) => new URLConstructor(text) },
  'internal/util': {
    customInspectSymbol: (primordials.SymbolFor as SymbolConstructor['for'])(
      'nodejs.util.inspect.custom',
    ),
    kEmptyObject: primordials.ObjectFreeze({ __proto__: null }),
  },
  'internal/util/inspect': { inspect },
  'internal/validators': {
    ...nodeInternals('internal/validators'),
    /** Node's own, which io's set does not carry. */
    validatePort(port: unknown, name: string): void {
      if (
        (typeof port !== 'number' && typeof port !== 'string') ||
        (typeof port === 'string' && primordials.StringPrototypeTrim(port) === '') ||
        +port !== +port >>> 0 ||
        +port > 0xffff
      )
        throw new ERR_SOCKET_BAD_PORT(name, port);
    },
  },
  'internal/worker/js_transferable': {
    // Unmarked, a clone of an instance is `{}`; Node's shares its rules with the other thread. The browser
    // hosts read the first mark, the isolate's `structuredClone` the second.
    markTransferMode(value: object): void {
      markAsUncloneable(value);
      markTransferMode(value);
    },
    kClone: HostSymbol('messaging_clone_symbol'),
    kDeserialize: HostSymbol('messaging_deserialize_symbol'),
  },
};
const BINDINGS: Readonly<Record<string, unknown>> = {
  block_list: { BlockList: BlockListHandle, SocketAddress: AddressHandle, AF_INET, AF_INET6 },
  symbols: { owner_symbol: HostSymbol('owner_symbol') },
};

const classes = createNodeSockets(
  primordials,
  (id) => MODULES[id],
  (id) => BINDINGS[id],
);

export const nodeSockets = {
  ...classes,
  /** `net.js`, `connect` and `createServer`: what a wrong `blockList` hears. */
  checkBlockList(value: unknown): void {
    if (!classes.BlockList.isBlockList(value))
      throw new ERR_INVALID_ARG_TYPE('options.blockList', 'net.BlockList', value);
  },
};
