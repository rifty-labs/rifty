import type { FsSync } from '@riftydev/vfs';

export type BuiltinOverrides = Pick<ReadonlyMap<string, Record<string, unknown>>, 'get'>;
interface SameRealmLoader {
  require(id: string): unknown;
  import(id: string, from: string): Promise<unknown>;
}

export type ChildLoaderOwner = (
  cwd: string,
  overrides: BuiltinOverrides,
  childGlobal: object,
) => SameRealmLoader;

// Registered once by the loader entry. Host imports have no owning loader.
type Factory = (
  store: FsSync,
  cwd: string,
  overrides?: BuiltinOverrides,
  childGlobal?: object,
) => SameRealmLoader;
export let sameRealmLoader: Factory | undefined;
export function setSameRealmLoader(factory: Factory): void {
  sameRealmLoader = factory;
}
