import { primordials } from './primordials/node-primordials.ts';
/**
 * Node's `kResistStopPropagation`/`kWeakHandler` symbols bound by the host before guest code:
 * Node's own in the isolate (ADR-0579) and in-process, or the Cs `AbortSignal.prototype`
 * patch on browser hosts (`abort-signal-patch.ts`). Unbound, a listener is plain.
 */
let kResistStopPropagation: symbol | undefined;
let kWeakHandler: symbol | undefined;

// Loading io reserves keys for the generated core. Only Node hosts activate
// them for other listeners. WASI and standalone imports keep plain listeners.
let reserved: { kResistStopPropagation: symbol; kWeakHandler: symbol } | undefined;
export function reserveStreamEventKeys(keys: NonNullable<typeof reserved>): void {
  reserved = keys;
}

export function bindNodeEventTargetSymbols(symbols: {
  readonly kResistStopPropagation: symbol;
  readonly kWeakHandler?: symbol;
}): void {
  if (
    reserved &&
    (reserved.kResistStopPropagation !== symbols.kResistStopPropagation ||
      (symbols.kWeakHandler !== undefined && reserved.kWeakHandler !== symbols.kWeakHandler))
  )
    throw new primordials.Error('node-streams: internal/event_target bound after its first read');
  kResistStopPropagation = symbols.kResistStopPropagation;
  if (symbols.kWeakHandler !== undefined) kWeakHandler = symbols.kWeakHandler;
}

export function boundEventTargetSymbols(): {
  readonly kResistStopPropagation: symbol | undefined;
  readonly kWeakHandler: symbol | undefined;
} {
  return { kResistStopPropagation, kWeakHandler };
}

/** `{ __proto__: null, once: true, [kResistStopPropagation]: true }` as Node's internal listeners pass it. */
export function resistingOnceOptions(): AddEventListenerOptions {
  const options = { __proto__: null, once: true } as unknown as Record<PropertyKey, unknown>;
  if (kResistStopPropagation !== undefined) options[kResistStopPropagation] = true;
  return options as AddEventListenerOptions;
}
