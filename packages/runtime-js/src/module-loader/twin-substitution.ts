import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import satisfies from 'semver/functions/satisfies.js';

export interface TwinRedirectRule {
  readonly packageName: string;
  readonly admittedRange: string;
  readonly installedSource?: string;
  readonly redirects: Readonly<Record<string, string>>;
  readonly twin: {
    readonly packageName: string;
    readonly version: 'same-as-trigger' | 'pinned-by-project';
  };
}

export type EnsureTwinFn = (packageName: string, version: string) => string | null | undefined;

export interface TwinRedirectEvent {
  readonly from: string;
  readonly to: string;
  readonly packageName: string;
  readonly version: string;
  readonly twinPackageName: string;
  readonly twinVersion: string;
}

export interface TwinSubstitutionOptions {
  /** Only the program's main, never what it imports, preloads or require.resolve. */
  readonly mainSource?: (fs: FsSync, id: string, dir: string | null) => string | undefined;
  readonly accepts?: (
    name: string,
    version: string,
    subpath: string,
    bytes: Uint8Array,
    fs: FsSync,
    dir: string,
  ) => boolean;
  /** The twin's version for an installed package's; its own by default. Throws where there is none. */
  readonly versionOf?: (name: string, version: string, fs: FsSync) => string;
  /** Synchronous prefilter before type-marker traversal or lazy catalogue access. */
  readonly matches?: (path: string, name: string | undefined) => boolean;
  /** A child can obtain the provider synchronously on first use. */
  readonly onMissingRule?: (
    name: string,
    version: string,
    subpath: string,
    bytes: Uint8Array,
  ) => TwinSubstitutionOptions | undefined;
  readonly catalogue: readonly TwinRedirectRule[];
  readonly ensureTwin: EnsureTwinFn;
  readonly onRedirect?: (event: TwinRedirectEvent) => void;
  readonly sourceFor?: TwinSubstitutionHook['sourceFor'];
}

interface PackageScope {
  readonly dir: string;
  readonly pkg: { readonly name?: string; readonly version?: string };
}

export interface TwinSubstitutionHook {
  matches(path: string, name: string | undefined): boolean;
  redirect(realPath: string, owner: PackageScope | null, bytes: Uint8Array): string | undefined;
  owns?(scope: PackageScope): boolean;
  /** What runs in place of a file that cannot run here; its path resolves as ever. */
  sourceFor?(realPath: string, owner: PackageScope, text: string): string | undefined;
  clearCaches?(): void;
  mainSource?(id: string, dir: string | null): string | undefined;
}

/**
 * A loader's hook, made over its resolver's view. The caller builds it with
 * {@link createTwinSubstitutionHook}: a loader without twins carries neither the hook nor `semver`.
 */
export type TwinSubstitution = (vfs: FsSync) => TwinSubstitutionHook;

const utf8 = new TextDecoder();

function matchesTwin(vfs: FsSync, root: string, name: string, version: string): boolean {
  const path = joinPath(root, 'package.json');
  if (!vfs.statSyncOrNull(path)?.isFile) return false;
  const bytes = vfs.readFileBytesSync(path);
  try {
    const manifest = JSON.parse(utf8.decode(bytes)) as PackageScope['pkg'] | null;
    return manifest?.name === name && manifest.version === version;
  } catch {
    return false;
  }
}

export function createTwinSubstitutionHook(
  vfs: FsSync,
  options: TwinSubstitutionOptions,
): TwinSubstitutionHook {
  let rules:
    | Map<string, { rule: TwinRedirectRule; provider?: TwinSubstitutionOptions }>
    | undefined;
  const roots = new Map<string, { root: string; realRoot: string }>();

  return {
    matches: options.matches ?? (() => true),
    clearCaches: () => roots.clear(),
    ...(options.sourceFor && { sourceFor: options.sourceFor }),
    ...(options.mainSource && {
      mainSource: (id: string, dir: string | null) => options.mainSource?.(vfs, id, dir),
    }),
    owns({ dir, pkg }) {
      return roots.get(`${pkg.name}@${pkg.version}`)?.realRoot === dir;
    },
    redirect(realPath, owner, bytes) {
      // The resolver already found the real file's scope, including links and npm aliases.
      if (!owner || typeof owner.pkg.name !== 'string') return;
      const packageName = owner.pkg.name;
      rules ??= new Map(
        options.catalogue.map((rule) => [rule.packageName, { rule, provider: options }]),
      );
      const subpath = realPath.slice(owner.dir === '/' ? 1 : owner.dir.length + 1);
      const installed = typeof owner.pkg.version === 'string' ? owner.pkg.version.trim() : '';
      if (
        options.accepts &&
        !options.accepts(packageName, installed, subpath, bytes, vfs, owner.dir)
      )
        return;
      let { rule, provider } = rules.get(packageName) ?? {};
      const request = () =>
        options.onMissingRule?.(packageName, installed || 'unknown', subpath, bytes);
      if (!rule) {
        provider = request();
        rule = provider?.catalogue.find((item) => item.packageName === packageName);
      }
      if (!rule || !Object.hasOwn(rule.redirects, subpath)) return;
      if (rule.installedSource !== undefined && utf8.decode(bytes) === rule.installedSource) return;
      const version = options.versionOf?.(packageName, installed, vfs) ?? installed;
      const feature = `twin-catalogue.${packageName}@${version || 'unknown'}`;
      if (!satisfies(version, rule.admittedRange)) {
        throw new NotImplementedError(
          `${feature}.range`,
          `outside admitted range ${rule.admittedRange}`,
        );
      }

      const twin = rule.twin.packageName;
      const key = `${twin}@${version}`;
      const inspect = (root: ReturnType<EnsureTwinFn>) => {
        if (!root || !matchesTwin(vfs, root, twin, version)) return 'missing-twin' as const;
        const realRoot = vfs.realpathSync(root);
        const target = joinPath(realRoot, rule.redirects[subpath] as string);
        if (!vfs.statSyncOrNull(target)?.isFile || vfs.realpathSync(target) !== target) {
          return 'entry-drift' as const;
        }
        return { root, realRoot, target };
      };
      // Consult the provider once on a miss or if a previously verified root changed.
      let entry = inspect(roots.get(key)?.root);
      if (typeof entry === 'string') {
        roots.delete(key);
        // Cache the rule, never a version-specific provider. Retry failures and changed roots.
        provider ??= request();
        entry = inspect(provider?.ensureTwin(twin, version));
        if (typeof entry === 'string') {
          throw new NotImplementedError(
            `${feature}.${entry}`,
            `expected ${key}/${rule.redirects[subpath]}`,
          );
        }
      }
      if (!rules.has(packageName)) rules.set(packageName, { rule });
      roots.set(key, entry);
      const { target } = entry;
      options.onRedirect?.({
        from: realPath,
        to: target,
        packageName,
        version,
        twinPackageName: twin,
        twinVersion: version,
      });
      return target;
    },
  };
}
