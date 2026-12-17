// Run separately from the uninstrumented Node comparison. Reading Node 24's
// lazy FormData descriptor itself installs Undici's dispatcher, so warm it first.
export const LOCKED_GLOBAL_PROBE = `{
  void globalThis.FormData;
  const before = Object.getOwnPropertyDescriptors(globalThis);
  process.once('exit', () => {
    const changed = Reflect.ownKeys(globalThis).some(key => {
      const now = Object.getOwnPropertyDescriptor(globalThis, key);
      if (now.configurable) return false;
      return !Object.hasOwn(before, key) ||
        Object.keys(now).some(field => !Object.is(now[field], before[key][field]));
    });
    console.error('locked global:', changed);
  });
}`;

export function workerFromProbe(stderr: string) {
  const match = /locked global: (true|false)\n$/u.exec(stderr);
  if (!match) throw new Error(`Missing Node locked-global result: ${stderr}`);
  return match[1] === 'true' ? 'replaced' : 'retained';
}
