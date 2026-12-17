/**
 * The sync RPC methods a realm answers, whatever carries the request: a Worker's SharedArrayBuffer
 * ring ({@link SyncRpcDispatcher}) or, without cross-origin isolation, its Service Worker (ADR-0539).
 */

import type { DecodedSyncRpcRequest, SyncRpcBinaryRequest } from './sync-rpc.ts';

/**
 * Handler signature for a registered RPC method. Returning a thenable
 * defers the reply until the promise settles; rejections become
 * `{ok:false, error}` replies.
 */
export interface SyncRpcCallerContext {
  readonly callerPid?: number;
  /** Ends with this physical attachment, including Worker exit and forced termination. */
  readonly detached?: AbortSignal;
  /** An accepted kill fences async replies before the descendant barrier retires the Worker. */
  readonly canResume?: () => boolean;
}

export type SyncRpcHandler<T = unknown> = (
  payload: unknown,
  context?: SyncRpcCallerContext,
) => T | Promise<T>;

/** Decode one method's ADR-0366 application payload before semantic dispatch. */
export type SyncRpcBinaryRequestDecoder = (payload: Uint8Array) => unknown;

/** Per-method binary request support; absent keeps the method JSON-only. */
export interface SyncRpcRegistrationOptions {
  readonly decodeBinaryRequest?: SyncRpcBinaryRequestDecoder;
}

interface SyncRpcRegistration {
  readonly handler: SyncRpcHandler;
  readonly decodeBinaryRequest?: SyncRpcBinaryRequestDecoder;
}

export class SyncRpcHandlers {
  private readonly handlers: Map<string, SyncRpcRegistration>;

  /** `shared`: one table behind both objects. */
  constructor(shared?: SyncRpcHandlers) {
    this.handlers = shared?.handlers ?? new Map();
  }

  /**
   * Register a handler for `method`. Re-registering the same method
   * replaces the previous handler (idempotent — useful for tests that
   * tear down and recreate the dispatcher).
   */
  register<T = unknown>(
    method: string,
    handler: SyncRpcHandler<T>,
    options: SyncRpcRegistrationOptions = {},
  ): void {
    this.handlers.set(method, {
      handler: handler as SyncRpcHandler,
      ...(options.decodeBinaryRequest !== undefined && {
        decodeBinaryRequest: options.decodeBinaryRequest,
      }),
    });
  }

  /** Remove a previously-registered handler. No-op if absent. */
  unregister(method: string): void {
    this.handlers.delete(method);
  }

  /** Semantic dispatch shared by SAB and no-COI SW transports (ADR-0539). */
  dispatch(req: DecodedSyncRpcRequest, caller: SyncRpcCallerContext = {}): unknown {
    const registration = this.handlers.get(req.method);
    if (!registration) {
      throw Object.assign(new Error(`SyncRpcDispatcher: no handler for '${req.method}'`), {
        code: 'ERPCNOHANDLER',
      });
    }
    let payload: unknown = req.payload;
    if (isBinaryRequest(req)) {
      if (registration.decodeBinaryRequest === undefined) {
        throw Object.assign(
          new TypeError(`SyncRpcDispatcher: '${req.method}' does not accept binary requests`),
          { code: 'ERPCBINARYUNSUPPORTED' },
        );
      }
      payload = registration.decodeBinaryRequest(req.payload);
    }
    return registration.handler(payload, caller);
  }
}

function isBinaryRequest(req: DecodedSyncRpcRequest): req is SyncRpcBinaryRequest {
  return 'binary' in req && req.binary === true;
}
