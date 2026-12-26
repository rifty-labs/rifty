import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

// In Node itself, as in a Worker: Node's names stay, each other goes. `SafeMap` is one of `primordials`.
it("keeps Node's names and takes the embedder's", () => {
  const program = `
const names = () => Object.getOwnPropertyNames(globalThis);
const nodes = names();
Object.assign(globalThis, { WorkerGlobalScope: class {}, SafeMap: 1, setting: 1, '': 1 });
const { installGuestRealm } = await import(${JSON.stringify(new URL('./guest-realm.ts', import.meta.url).href)});
installGuestRealm();
const after = names();
console.log(JSON.stringify({
  extra: after.filter((name) => !nodes.includes(name)),
  gone: nodes.filter((name) => !after.includes(name)),
}));`;
  const out = execFileSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-'],
    { input: program, encoding: 'utf8' },
  );
  expect(JSON.parse(out)).toEqual({ extra: ['ª'], gone: [] });
});
