/**
 * `worker_threads.receiveMessageOnPort` (ADR-0653): the oldest unread message of a port, read
 * without the event loop, and the byte form a thread's port writes for it.
 */

import { NotImplementedError } from '@riftydev/io';
import { messagePortSync } from '../internal/message-port-ref.ts';
import type { PortMessageCodec } from '../internal/message-port-sync.ts';
import { withCode } from '../internal/primordial-error.ts';
import type { NodeEntryThreadPort } from './node-entry-runtime-config.ts';
import { Deserializer, Serializer, codec as openBytes } from './v8-serdes/classes.ts';
import { nodeCloneError } from './worker_threads-clone-error.ts';
import { readPostTransferList } from './worker_threads-transfer-list.ts';

const MessagePortClass = globalThis.MessagePort;
const DOMExceptionClass = globalThis.DOMException;

class MessageSerializer extends Serializer {
  readonly _refusesPlatformObjects = true;
  _getDataCloneError(message: string): Error {
    return new DOMExceptionClass(message, 'DataCloneError');
  }
}

/**
 * A structured clone's bytes; `null` = it holds what bytes cannot carry, or `v8-serdes.js` did not come.
 * Never a throw: the thread would not wake the parent that waits for this post (synckit).
 */
function encodeMessage(clone: unknown): Uint8Array | null {
  try {
    const serializer = new MessageSerializer();
    serializer.writeHeader();
    serializer.writeValue(clone);
    return serializer.releaseBuffer();
  } catch {
    return null;
  }
}

const codec: PortMessageCodec = {
  encode: encodeMessage,
  transferList: (argument, port) => readPostTransferList(argument, 'MessagePort.postMessage', port),
  refusal: (error) => nodeCloneError(error, 'MessagePort.postMessage'),
};

/** In a thread, before its program gets `workerData`: its posts on these ports are readable there. */
export function adoptThreadPorts(ports: readonly NodeEntryThreadPort[]): void {
  for (const { port, ...link } of ports) messagePortSync()?.adopt(port, link, codec);
}

function decodeMessage(bytes: Uint8Array): unknown {
  const deserializer = new Deserializer(bytes);
  deserializer.readHeader();
  return deserializer.readValue();
}

/** `ownPort`: this thread's `parentPort`, which is no `MessagePort` here. */
export function receiveMessageOnPort(
  port: unknown,
  ownPort: unknown,
): { message: unknown } | undefined {
  if (port !== null && port !== undefined && port === ownPort)
    throw new NotImplementedError('worker_threads.receiveMessageOnPort.parentPort');
  if (MessagePortClass === undefined || !(port instanceof MessagePortClass))
    throw withCode(
      new TypeError('The "port" argument must be a MessagePort instance'),
      'ERR_INVALID_ARG_TYPE',
    );
  const sync = messagePortSync();
  if (sync === undefined) throw new NotImplementedError('worker_threads.receiveMessageOnPort');
  openBytes(); // a read that fails takes no message
  const read = sync.receive(port);
  if (read === null) return undefined;
  return { message: 'bytes' in read ? decodeMessage(read.bytes) : read.value };
}
