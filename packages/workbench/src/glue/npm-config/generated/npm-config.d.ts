/** `@npmcli/config`: over every source, or at one of them. */
export interface NpmConfig {
  /** npm's own environment; `load` adds what its children get (`set-envs.js`). */
  readonly env: Readonly<Record<string, string>>;
  /** By source, the strongest first; each inherits from the next. */
  readonly list: readonly Readonly<Record<string, unknown>>[];
  readonly data: ReadonlyMap<
    string,
    {
      readonly data: Readonly<Record<string, unknown>> /** The file, or what it is called. */;
      readonly source: string;
    }
  >;
  readonly definitions: Readonly<Record<string, object>>;
  /** nopt's: the command and its operands. */
  readonly parsedArgv: { readonly remain: readonly string[] };
  /** The values npm's commands run with; read once, kept until `set`. */
  readonly flat: Readonly<Record<string, unknown>>;
  get(key: string, where?: string): unknown;
  set(key: string, value: unknown, where: string): void;
  find(key: string): string | null;
  load(): Promise<void>;
  loadLocalPrefix(): Promise<void>;
  localPrefix: string;
  localPackage: boolean;
  /** Drops the values that are wrong and says so; throws for a key without a host. */
  validate(): boolean;
  /** Says what `load` found, `validate`'s refusal comes first. */
  logWarnings(): void;
}

export interface NpmConfigModules {
  readonly Config: new (options: object) => NpmConfig;
  readonly settings: {
    readonly definitions: Readonly<Record<string, object>>;
    readonly shorthands: object;
    readonly nerfDarts: readonly string[];
  };
  /** npm-registry-fetch's `auth.js`: the key for `uri`; `regKey:authKey`: the setting it is of. */
  getAuth(
    uri: string,
    options: object,
  ): { token: string | null; auth: string | null; regKey: string | false; authKey: string | null };
  /** Without the secrets npm knows by their look. */
  redact(value: unknown): unknown;
  /** Each word of a line so. */
  redactLog(value: string): string;
}

/** npm's own modules over what the host gives them as `require`. */
declare const createNpmConfig: (
  require: (name: string) => unknown,
  process: object,
) => NpmConfigModules;
export default createNpmConfig;
