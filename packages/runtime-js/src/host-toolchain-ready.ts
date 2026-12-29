import { SANDBOX_TOOLCHAIN_PROTOCOL } from './protocol.ts';

/** The backend a toolchain Worker's ready frame names; `null`: not such a frame, or of another release. */
export function decodeToolchainReady(value: unknown): 'opfs' | 'memory' | null {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    return null;
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(descriptors).sort().join();
  if (!/^capabilities,protocol,type,vfsBackend(,vfsReason)?$/.test(keys)) return null;
  if (Object.values(descriptors).some((descriptor) => !('value' in descriptor))) return null;
  const frame = value as Record<string, unknown>;
  const { capabilities } = frame;
  if (!Array.isArray(capabilities) || capabilities.some((id) => typeof id !== 'string'))
    return null;
  if (
    'vfsReason' in frame &&
    (frame.vfsBackend !== 'memory' || typeof frame.vfsReason !== 'string')
  )
    return null;
  if (frame.type !== 'toolchain-ready' || frame.protocol !== SANDBOX_TOOLCHAIN_PROTOCOL)
    return null;
  return frame.vfsBackend === 'opfs' || frame.vfsBackend === 'memory' ? frame.vfsBackend : null;
}
