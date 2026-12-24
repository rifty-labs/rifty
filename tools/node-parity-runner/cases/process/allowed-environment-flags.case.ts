import type { ParityCase } from '../../src/types.ts';

// What `NODE_OPTIONS` may carry (`v8flags`, under gulp and babel-node, copies it). Node lists the
// flags in its hash map's order: sorted here.
const c: ParityCase = {
  kind: 'cjs',
  code: `
    const process = require('node:process');
    const flags = process.allowedNodeEnvironmentFlags;
    const { value, ...descriptor } = Object.getOwnPropertyDescriptor(process, 'allowedNodeEnvironmentFlags');
    console.log(JSON.stringify(descriptor), value === flags, flags instanceof Set, flags.constructor.name);
    console.log(Array.from(flags).sort().join());
    console.log(flags.size, [...flags.keys()].length, [...flags.entries()].every(([a, b]) => a === b));
    let seen = 0;
    flags.forEach(function (flag, key, set) { if (flag === key && set === flags && this.own) seen++; }, { own: true });
    console.log(seen);
    for (const key of ['--max_old_space_size=4', 'max-old-space-size', '-r', 'r', '--r', '-max-old-space-size', '--', '-',
      '', 'no-warnings', '--no_warnings=1', 'no-warnings=1', '--expose_gc', '--no-expose-gc', '--eval', '--help', '--bogus', 5, undefined])
      console.log(String(key), flags.has(key));
    console.log(flags.add('--x') === flags, flags.delete('--require'), flags.clear(), flags.has('--x'), flags.has('--require'));
    console.log(flags.forEach.length, flags.constructor.length, new flags.constructor(['a', 'a']).size, [...flags.union(new Set(['--x']))].length);
    console.log(Object.isFrozen(flags), Object.isFrozen(flags.constructor), Object.isFrozen(flags.constructor.prototype));
  `,
};

export default c;
