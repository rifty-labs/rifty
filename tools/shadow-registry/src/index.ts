/**
 * Shadow-registry — consolidated data tables for in-browser substitutions.
 *
 * The generated `/internal` catalog owns typed substitution recipes. `internalsShims` are
 * install-time file-sets keyed by the trigger package's registry name (an `npm:` alias has it
 * too), written by `install()` into the actual installed package dir (nested/hoisted-aware). One
 * content per (name, version-range) — never run-mode-dependent (ADR-0188).
 */
import { BCRYPT_SHIM } from './bcrypt-shim.ts';
import { ROLLUP_NATIVE_SHIM } from './rollup-shim.ts';

/**
 * Install-time internals shim (ADR-0188). Applied by `@riftydev/npm-client`
 * whenever the KEY package installs at a version inside `range`; outside the
 * range the installer loud-throws `NotImplementedError('shadow-registry.<name>@<version>')`
 * — never a stale shim silently applied — unless the version names no native build (rollup before 4).
 */
export interface InternalsShim {
  /** Semver range of installed trigger versions the files are proven against. */
  readonly range: string;
  /** Files keyed by package-relative path (e.g. `dist/native.js`). */
  readonly files: Record<string, string>;
  /** Packages the shim files require, by name; `$version` is the trigger's own (ADR-0188). */
  readonly companions?: Readonly<Record<string, string>>;
}

/** Install-time internals shims keyed by the trigger package's registry name. */
export const internalsShims: Record<string, InternalsShim> = {
  // Rollup ships platform-native bindings rifty can never run; the shim
  // delegates to @rollup/wasm-node, companion-pinned to rollup's own version
  // (the serialized AST buffer layout is version-coupled).
  rollup: {
    range: '^4.0.0 || ^5.0.0',
    companions: { '@rollup/wasm-node': '$version' },
    files: { 'dist/native.js': ROLLUP_NATIVE_SHIM },
  },
  // The whole API is one file, the same in every version; bcryptjs has it in JavaScript.
  bcrypt: {
    range: '*',
    companions: { bcryptjs: '3.0.3' },
    files: { 'bcrypt.js': BCRYPT_SHIM },
  },
};
