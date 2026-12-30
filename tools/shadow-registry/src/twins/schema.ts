/**
 * Data-only schema for load-time native-package → WebAssembly twin redirects.
 */

export interface TwinRedirectTarget {
  /** Published twin package name (e.g. `'esbuild-wasm'`). */
  readonly packageName: string;
  /** The installed trigger package's version, or the one its project pins (`versionOf`). */
  readonly version: 'same-as-trigger' | 'pinned-by-project';
}

export interface TwinCatalogueEntry {
  /** Trigger package name owning the resolved file on disk. */
  readonly packageName: string;
  /** Semver range of installed trigger versions proven against the twin. */
  readonly admittedRange: string;
  /** Package-relative trigger subpath → package-relative twin subpath. */
  readonly redirects: Readonly<Record<string, string>>;
  /** Published twin package supplying the redirected files. */
  readonly twin: TwinRedirectTarget;
}
