import { loopbackHost } from '@riftydev/io/internal/primitives';
import { registryOrigin } from '@riftydev/net/page';

export interface SandboxToolchainOptions {
  /** Bundler-resolved `@riftydev/workbench/no-coi-toolchain-worker` URL. */
  readonly workerUrl: string | URL;
  readonly registryUrl?: string;
  readonly registryOrigin?: string;
  /** Provisional. Same-origin npm image for new project commands. */
  readonly npmImageUrl?: string | URL;
  /**
   * What the image answers: every npm and npx command (`'replace'`, omission), or only those
   * rifty's own npm does not have (`'fallback'`), fetched by the first of them.
   */
  readonly npmImageMode?: 'replace' | 'fallback';
}

export function sandboxRegistry({
  registryUrl,
  npmImageUrl,
  npmImageMode,
  registryOrigin: origin,
}: SandboxToolchainOptions) {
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
    if (loopbackHost.test(base.hostname))
      throw new TypeError(
        'Original npm needs toolchain.registryOrigin for a loopback registry proxy',
      );
    return { ...npm(base.href), registryUrl: base.href };
  }
  const upstream = registryOrigin(origin);
  if (npmImageUrl !== undefined && loopbackHost.test(new URL(upstream).hostname))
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
