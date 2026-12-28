/**
 * `worker_threads.receiveMessageOnPort` (ADR-0653): the oldest unread message of a port, read
 * without the event loop, and the byte form a thread's port writes for it.
 */

import { NotImplementedError } from '@riftydev/io';
import type { MovedPort } from '../internal/message-port-link.ts';
import { messagePortSync, portLinks } from '../internal/message-port-ref.ts';
import type { PortMessageCodec } from '../internal/message-port-sync.ts';
import { withCode } from '../internal/primordial-error.ts';
import { Deserializer } from './v8-serdes/deserializer.ts';
import { NOT_PLAIN, Serializer, writeMessage } from './v8-serdes/serializer.ts';
import { nodeCloneError } from './worker_threads-clone-error.ts';
import { readPostTransferList } from './worker_threads-transfer-list.ts';

const MessagePortClass = globalThis.MessagePort;
const DOMExceptionClass = globalThis.DOMException;
const RangeErrorClass = globalThis.RangeError;

class MessageSerializer extends Serializer {
  _getDataCloneError(message: string): Error {
    return new DOMExceptionClass(message, 'DataCloneError');
  }
}

function encode(value: unknown, plainOnly: boolean): readonly (Uint8Array | null)[] | undefined {
  try {
    return writeMessage(new MessageSerializer(), value, plainOnly);
  } catch (error) {
    // Too deep a value goes to the port as it is: its clone would be one level deeper.
    return error === NOT_PLAIN || (plainOnly && !(error instanceof RangeErrorClass))
      ? undefined
      : [null];
  }
}

export const portMessageCodec: PortMessageCodec = {
  encode,
  transferList: (argument, port) => readPostTransferList(argument, 'MessagePort.postMessage', port),
  refusal: (error) => nodeCloneError(error, 'MessagePort.postMessage'),
};

/** In a thread, before its program gets `workerData`: its posts on these ports are readable there. */
export function adoptThreadPorts(ports: readonly MovedPort[]): void {
  portLinks()?.adopt(ports, portMessageCodec);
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
  const read = sync.receive(port);
  if (read === null) return undefined;
  return { message: 'bytes' in read ? decodeMessage(read.bytes) : read.value };
}
