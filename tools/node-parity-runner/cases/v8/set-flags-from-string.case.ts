import type { ParityCase } from '../../src/types.ts';

// What Node does before V8 sees the flag; a flag itself is a named refusal (`loud-members.test.ts`).
const c: ParityCase = {
  kind: 'esm',
  code: `
    import v8, { setFlagsFromString } from 'node:v8';

    const { value, ...rest } = Object.getOwnPropertyDescriptor(v8, 'setFlagsFromString') ?? {};
    console.log(typeof value, value?.name, value?.length, JSON.stringify(rest), value === setFlagsFromString);
    for (const flags of [undefined, null, 1, ['--expose_gc'], new String('--expose_gc')]) {
      try {
        setFlagsFromString(flags);
      } catch (error) {
        console.log(error.name, error.code, error.message, String(error));
      }
    }
  `,
};

export default c;
