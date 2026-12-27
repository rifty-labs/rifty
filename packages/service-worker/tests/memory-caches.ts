/** Cache Storage for a fake SW scope: Node has none. One object is one browser profile. */
export function memoryCaches(): CacheStorage {
  const stores = new Map<string, Map<string, Response>>();
  return {
    async open(name: string) {
      const store = stores.get(name) ?? new Map<string, Response>();
      stores.set(name, store);
      return {
        put: async (key: string, response: Response) => void store.set(key, response),
        match: async (key: string) => store.get(key)?.clone(),
      };
    },
  } as unknown as CacheStorage;
}
