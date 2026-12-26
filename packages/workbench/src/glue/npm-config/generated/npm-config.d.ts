/** `@npmcli/config`: over every source, or at one of them. */
export interface NpmConfig {
  /** npm's own environment; `load` adds what its children get (`set-envs.js`). */
  readonly env: Readonly<Record<string, string>>;
  /** By source, the strongest first; each inherits from the next. */
  readonly list: readonly Readonly<Record<string, unknown>>[];
  get(key: string, where?: string): unknown;
  find(key: string): string | null;
  load(): Promise<void>;
  loadLocalPrefix(): Promise<void>;
  localPrefix: string;
  localPackage: boolean;
  /** Drops the values that are wrong and says so; throws for a key without a host. */
  validate(): boolean;
  logWarnings(): void;
}

export interface NpmConfigModules {
  readonly Config: new (options: object) => NpmConfig;
  readonly settings: {
    readonly definitions: Readonly<Record<string, object>>;
    readonly shorthands: object;
    readonly nerfDarts: readonly string[];
  };
  /** npm-registry-fetch's `auth.js`: the key for `uri`. */
  getAuth(uri: string, options: object): { token: string | null; auth: string | null };
  /** Without the secrets npm knows by their look. */
  redact(value: unknown): unknown;
}

/** npm's own modules over what the host gives them as `require`. */
declare const createNpmConfig: (
  require: (name: string) => unknown,
  process: object,
) => NpmConfigModules;
export default createNpmConfig;
