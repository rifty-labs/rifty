import { isLoopbackHost, registryOrigin } from '@riftydev/net';
import type { ToolchainCreateSandboxOptions } from './sandbox.ts';

export function sandboxRegistry({
  registryUrl,
  npmImageUrl,
  npmImageMode,
  registryOrigin: origin,
}: ToolchainCreateSandboxOptions['toolchain']) {
  if (
    registryUrl !== undefined &&
    (typeof registryUrl !== 'string' ||
      registryUrl.trim().length === 0 ||
      registryUrl.includes('\0'))
  )
    throw new TypeError('toolchain.registryUrl must be a non-empty string without NUL');

  if (npmImageMode !== undefined && npmImageMode !== 'replace' && npmImageMode !== 'fallback')
    throw new TypeError("toolchain.npmImageMode must be 'replace' or 'fallback'");
  if (npmImageMode !== undefined && npmImageUrl === undefined)
    throw new TypeError('toolchain.npmImageMode requires npmImageUrl');
  const npm = (registry: string | null) =>
    npmImageUrl === undefined
      ? {}
      : {
          npmImageUrl: imageLocation(npmImageUrl),
          ...(npmImageMode === 'fallback' ? { npmFallback: { registry } } : {}),
        };
  if (origin === undefined && (npmImageUrl === undefined || registryUrl === undefined))
    return { ...npm(null), ...(registryUrl === undefined ? {} : { registryUrl }) };
  if (!registryUrl) throw new TypeError('toolchain.registryOrigin requires registryUrl');
  const base = new URL(registryUrl, globalThis.location?.href);
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    /[?#]/.test(base.href)
  )
    throw new TypeError('toolchain.registryUrl must be a credential-free HTTP(S) path');
  if (origin === undefined) {
    if (isLoopbackHost(base.hostname))
      throw new TypeError(
        'Original npm needs toolchain.registryOrigin for a loopback registry proxy',
      );
    return { ...npm(base.href), registryUrl: base.href };
  }
  const upstream = registryOrigin(origin);
  if (npmImageUrl !== undefined && isLoopbackHost(new URL(upstream).hostname))
    throw new TypeError('Original npm needs a non-loopback toolchain.registryOrigin');
  return {
    ...npm(upstream),
    registryUrl: base.href,
    registryOrigin: upstream,
    httpRegistry: JSON.stringify({ origin: upstream, base: base.href }),
  };
}

function imageLocation(value: string | URL): string {
  if (
    !(value instanceof URL) &&
    (typeof value !== 'string' || !value.trim() || value.includes('\0'))
  )
    throw new TypeError('toolchain.npmImageUrl must name an npm image');
  const image = new URL(value, globalThis.location.href);
  if (
    image.origin !== globalThis.location.origin ||
    !['http:', 'https:'].includes(image.protocol) ||
    image.username ||
    image.password
  )
    throw new TypeError('toolchain.npmImageUrl must be a same-origin HTTP(S) URL');
  return image.href;
}
