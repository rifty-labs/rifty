/**
 * Native-dependency gate (ADR-0051, D-005 source #6). rifty runs JS + WASI WASM
 * only — never `.node` addons or native binaries. `cpu` (not `os`) is the
 * signal: pure-JS rarely pins it, every real native does; `os`-only is a soft
 * warning many JS packages use. One predicate, read where the installer refuses
 * a placed package, explains npm's `EBADPLATFORM`, and tells why an optional one
 * is left out, and by the lock-lane prefetch (`tools/registry`, ADR-0586). A
 * non-string entry is no `!` exclusion (npm's `checkList` throws when it reaches
 * one; Arborist leaves such an optional package out). Type-only imports: Node
 * loads this file as source in the lane's Vite config.
 */
import type { VersionManifest } from './registry.ts';

export function nativeSupported(platform: Pick<VersionManifest, 'cpu'>): boolean {
  const cpu = platform.cpu;
  if (!Array.isArray(cpu) || cpu.length === 0) return true;
  return (
    cpu.includes('wasm') ||
    cpu.includes('wasm32') ||
    cpu.some((c) => typeof c === 'string' && c.startsWith('!'))
  );
}

export function assertNativeSupported(
  name: string,
  version: string,
  platform: Pick<VersionManifest, 'cpu' | 'os'>,
  installPath?: string,
): void {
  if (nativeSupported(platform)) return;
  throw Object.assign(
    new Error(
      `ENATIVEUNSUPPORTED: '${name}@${version}' ships a native binary (cpu: ${JSON.stringify(platform.cpu)}, os: ${JSON.stringify(platform.os ?? null)}) that cannot run in rifty's JS+WASI runtime, and no shadow-registry substitution is registered for it. See docs/public/compat/incompatible-packages.md.`,
    ),
    {
      code: 'ENATIVEUNSUPPORTED',
      packageName: name,
      version,
      reason: 'cpu-constraint',
      platform: { os: platform.os ?? null, cpu: platform.cpu },
      ...(installPath === undefined ? {} : { installPath }),
    },
  );
}
