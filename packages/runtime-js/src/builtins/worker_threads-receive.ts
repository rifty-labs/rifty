/**
 * `worker_threads.receiveMessageOnPort` (ADR-0653): the oldest unread message of a port, read
 * without the event loop, and the byte form a thread's port writes for it.
 */

import { NotImplementedError } from '@riftydev/io';
import { LateValues, realPort } from '../internal/message-port-late.ts';
import type { MovedPort } from '../internal/message-port-link.ts';
import { messagePortSync, portLinks } from '../internal/message-port-ref.ts';
import type { PortMessageCodec } from '../internal/message-port-sync.ts';
import { withCode } from '../internal/primordial-error.ts';
import { types } from './util-types.ts';
import { Deserializer } from './v8-serdes/deserializer.ts';
import { NOT_PLAIN, Serializer, writeMessage } from './v8-serdes/serializer.ts';
import { nodeCloneError } from './worker_threads-clone-error.ts';
import { readPostTransferList } from './worker_threads-transfer-list.ts';

const MessagePortClass = globalThis.MessagePort;
const DOMExceptionClass = globalThis.DOMException;
const RangeErrorClass = globalThis.RangeError;

const isLate = (value: object): boolean =>
  value instanceof MessagePortClass ||
  types.isSharedArrayBuffer(ArrayBuffer.isView(value) ? value.buffer : value);

class MessageSerializer extends Serializer {
  constructor(readonly late: unknown[] | undefined) {
    super();
  }
  _late(value: object): number | undefined {
    if (this.late === undefined || !isLate(value)) return undefined;
    // The reader gives a port at once: even numbers. Memory has odd ones.
    return (this.late.push(value) - 1) * 2 + (value instanceof MessagePortClass ? 0 : 1);
  }
  _getDataCloneError(message: string): Error {
    return new DOMExceptionClass(message, 'DataCloneError');
  }
}

function encode(
  value: unknown,
  plainOnly: boolean,
  late?: unknown[],
): readonly (Uint8Array | null)[] | undefined {
  try {
    return writeMessage(new MessageSerializer(late), value, plainOnly);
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

class MessageDeserializer extends Deserializer {
  constructor(
    bytes: Uint8Array,
    readonly late: LateValues,
  ) {
    super(bytes);
  }
  _readHostObject(): object {
    const number = this.readUint32();
    const id = number >>> 1;
    return number % 2 === 0 ? this.late.port(id) : this.late.memory(id);
  }
}

function decodeMessage(bytes: Uint8Array, late: LateValues): unknown {
  const deserializer = new MessageDeserializer(bytes, late);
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
  const read = sync.receive(realPort(port), (bytes) => {
    const late = new LateValues(portMessageCodec);
    const value = decodeMessage(bytes, late);
    if (!late.any) return { value, late: null };
    late.hold();
    return { value, late };
  });
  return read === null ? undefined : { message: read.value };
}
