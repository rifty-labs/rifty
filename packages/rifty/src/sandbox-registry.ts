import { registryOrigin } from '@riftydev/net';
import type { ToolchainCreateSandboxOptions } from './sandbox.ts';

export function sandboxRegistry({
  registryUrl,
  registryOrigin: origin,
}: ToolchainCreateSandboxOptions['toolchain']) {
  if (
    registryUrl !== undefined &&
    (typeof registryUrl !== 'string' ||
      registryUrl.trim().length === 0 ||
      registryUrl.includes('\0'))
  )
    throw new TypeError('toolchain.registryUrl must be a non-empty string without NUL');

  if (origin === undefined) return registryUrl === undefined ? {} : { registryUrl };
  if (!registryUrl) throw new TypeError('toolchain.registryOrigin requires registryUrl');
  const base = new URL(registryUrl, globalThis.location?.href);
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    /[?#]/.test(base.href)
  )
    throw new TypeError('toolchain.registryUrl must be a credential-free HTTP(S) path');
  return {
    registryUrl: base.href,
    httpRegistry: JSON.stringify({ origin: registryOrigin(origin), base: base.href }),
  };
}
