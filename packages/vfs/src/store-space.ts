/** What the browser gives this site for the realm's store, in bytes. */
export interface StoreSpace {
  readonly quota: number;
  readonly usage: number;
}
type Read = () => StoreSpace | null | Promise<StoreSpace | null>;

const none: Read = () => null;
let source: Read = none;

/** `null`: nothing measures the realm's store (it is in memory, or its host says nothing). */
export function storeSpace(): ReturnType<Read> {
  return source();
}

/** Where the store is opened, beside it; in a guest realm the owner is asked. `null`: nothing measures it. */
export function setStoreSpace(read: Read | null): void {
  source = read ?? none;
}

/** OPFS is in the site's quota, with all else the site stores. Made as the store opens: a program may replace `navigator`. */
export function siteStorageSpace(): Read {
  const { storage } = navigator;
  return async () => {
    const { quota, usage } = await storage.estimate();
    return quota === undefined || usage === undefined ? null : { quota, usage };
  };
}
