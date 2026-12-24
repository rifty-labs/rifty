/** What rifty reads of npm's Arborist (`generated/arborist.js`). */
export interface ArboristEdge {
  readonly name: string;
  readonly spec: string;
  readonly type: 'prod' | 'dev' | 'optional' | 'peer' | 'peerOptional' | 'workspace';
  readonly valid: boolean;
  readonly to: ArboristNode | null;
  readonly from: ArboristNode;
}

export interface ArboristNode {
  /** The path below the project, npm's key in the lock; '' is the project. */
  readonly location: string;
  /** The directory's name, an alias included. */
  readonly name: string;
  readonly packageName: string;
  readonly version: string;
  readonly package: Readonly<Record<string, unknown>>;
  readonly resolved: string | null;
  readonly integrity: string | null;
  readonly isLink: boolean;
  /** In a package's tarball; the root's own list does not count. */
  readonly inDepBundle: boolean;
  /** An optional package this platform cannot have: in the lock, not on disk. */
  readonly inert: boolean;
  readonly optional: boolean;
  readonly dev: boolean;
  readonly peer: boolean;
  readonly devOptional: boolean;
  readonly errors: readonly Error[];
  readonly edgesOut: ReadonlyMap<string, ArboristEdge>;
  readonly edgesIn: ReadonlySet<ArboristEdge>;
  readonly children: ReadonlyMap<string, ArboristNode>;
  readonly inventory: {
    values(): Iterable<ArboristNode>;
    get(location: string): ArboristNode | undefined;
  };
  readonly meta: { commit(): unknown; toString(): string };
}

export interface ArboristOptions {
  readonly path: string;
  readonly registry: string;
  readonly nodeVersion: string;
  readonly npmVersion: string;
  readonly cpu: string;
  readonly os: string;
  readonly libc: string;
  readonly packumentCache: object;
  readonly add?: readonly string[];
  readonly rm?: readonly string[];
}

export interface NpaSpec {
  readonly type: 'version' | 'range' | 'tag' | 'alias' | 'git' | 'remote' | 'file' | 'directory';
  readonly raw: string;
  readonly name: string | null;
  readonly fetchSpec: string;
  readonly subSpec?: NpaSpec;
}

export interface ArboristModules {
  readonly Arborist: new (
    options: ArboristOptions,
  ) => {
    buildIdealTree(options?: object): Promise<ArboristNode>;
    /** The tree of the lock alone. */
    loadVirtual(): Promise<ArboristNode>;
  };
  /** An optional package that failed goes with these. */
  readonly optionalSet: (node: ArboristNode) => ReadonlySet<ArboristNode>;
  readonly lockKeyOrder: readonly string[];
  /** How npm writes a lock. */
  readonly stringifyNicely: (
    data: object,
    order: readonly string[],
    indent: number | string,
  ) => string;
  /** What an ERESOLVE error or warning carries, in words. */
  readonly eresolve: {
    explain(conflict: object, chalk: object, depth: number): string;
    report(conflict: object, chalk: object, plain: object): { readonly explanation: string };
  };
  readonly npa: (spec: string | NpaSpec) => NpaSpec;
  readonly pickManifest: (
    packument: object,
    wanted: string,
    options: object,
  ) => Record<string, unknown> & { readonly name: string; readonly version: string };
  readonly PackageJson: {
    readonly normalizeSteps: readonly string[];
    new (): {
      fromContent(content: object): {
        normalize(options: { readonly steps: readonly string[] }): Promise<{
          readonly content: Record<string, unknown>;
        }>;
      };
    };
  };
}
