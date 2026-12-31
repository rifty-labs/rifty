/**
 * Guard every native structured-clone entry of a realm with `assertCloneable`
 * (clone-marks.ts) and io's untransferable mark on the transfer list (the
 * Buffer pool slab; `ArrayBuffer#transfer` too): `structuredClone`, realm `postMessage`,
 * `MessagePort#`/`Worker#`/`BroadcastChannel#postMessage`. Native order is
 * kept: the transfer argument is read first where the surface takes one (a
 * `transfer` getter may mutate the message), then the message is checked and
 * the original is cloned. Wrapped once per realm; names,
 * lengths and descriptors stay native (ADR-0447 transfer wrappers in
 * message-port-ref.ts are untouched and run after this check).
 */

import {
  browserGlobals,
  installTransferGuard,
  isMarkedAsUntransferable,
  realmRecord,
} from '@riftydev/io';
import { checkTransferList } from '../builtins/worker_threads-transfer-list.ts';
import {
  type StreamTransfer,
  assertCloneable,
  containsStream,
  streamTransfer,
} from './clone-marks.ts';
import { DOMException } from './dom-exception.ts';
import { copyList, ownerOf, readTransfer, setOwn, wrapMethod } from './transfer-argument.ts';

const INSTALLED = Symbol.for('rifty.runtime-js.clone-admission.v1');
// Captured at load: the wrapper runs after guest code may have patched `Reflect`.
const apply = Reflect.apply;

/** Node's refusal of a marked buffer (the Buffer pool slab, `markAsUntransferable`) in a transfer list. */
function refuseUntransferable(list: readonly unknown[]): void {
  for (let i = 0; i < list.length; i++) {
    if (isMarkedAsUntransferable(list[i])) {
      throw new DOMException('Cannot transfer object of unsupported type.', 'DataCloneError');
    }
  }
}

export function installCloneAdmission(): void {
  const realm = globalThis;
  if (realmRecord[INSTALLED] === true) return;
  Object.defineProperty(realmRecord, INSTALLED, { value: true });
  installTransferGuard();
  /** `transfer`: `null` = the surface takes no transfer argument (BroadcastChannel). */
  const admit =
    (transfer: 'sequence' | 'options' | null) =>
    (
      native: (this: unknown, ...args: unknown[]) => unknown,
      receiver: unknown,
      args: unknown[],
    ): unknown => {
      const forwarded = copyList(args);
      const read =
        transfer !== null && args.length >= 2
          ? readTransfer(args[1], transfer === 'sequence')
          : null;
      if (read && containsStream(read.list)) {
        // Blink can reject a detached buffer or source port AFTER serializing
        // the value. Check first, before a Node transfer hook locks a stream.
        const port = receiver instanceof MessagePort ? receiver : undefined;
        const worker = transfer === 'sequence' && !port;
        const list = checkTransferList(read.list, worker ? 'Worker.postMessage' : null, port);
        // A guest stream comes only from Node's web streams, which set it.
        const streams = streamTransfer as StreamTransfer;
        return streams.send(args[0], list, (value, moved) => {
          setOwn(forwarded, 0, value);
          setOwn(forwarded, 1, read.forward(moved));
          return streams.receive(apply(native, receiver, forwarded));
        });
      }
      if (read !== null) {
        refuseUntransferable(read.list);
        setOwn(forwarded, 1, read.forward(read.list));
      }
      assertCloneable(args[0]);
      return apply(native, receiver, forwarded);
    };
  for (const Ctor of [realm.MessagePort, browserGlobals().Worker]) {
    if (typeof Ctor === 'function') wrapMethod(Ctor.prototype, 'postMessage', admit('sequence'));
  }
  if (typeof realm.BroadcastChannel === 'function') {
    wrapMethod(realm.BroadcastChannel.prototype, 'postMessage', admit(null));
  }
  for (const [key, transfer] of [
    ['postMessage', 'sequence'],
    ['structuredClone', 'options'],
  ] as const) {
    const owner = ownerOf(realm, key);
    if (owner !== null) wrapMethod(owner, key, admit(transfer));
  }
}
