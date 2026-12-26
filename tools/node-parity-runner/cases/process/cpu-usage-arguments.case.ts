import type { ParityCase } from '../../src/types.ts';

// process.cpuUsage(): its shape and what it refuses. Its values are a browser's
// (tests/browser-unit/cpu-usage.spec.ts): the harness realm has none, so accepted arguments are left out.
const c: ParityCase = {
  code: `
    const process = require('node:process');
    const { cpuUsage } = process;
    console.log(cpuUsage === process.cpuUsage, cpuUsage.name, cpuUsage.length);
    console.log(JSON.stringify(Object.getOwnPropertyDescriptor(process, 'cpuUsage')));
    const previous = [
      1, true, 'a', Symbol('s'), [], [1], () => {}, {}, { user: 1 }, { user: '1', system: 1 },
      { user: 1, system: null }, { user: -1, system: 1 }, { user: 1, system: -1 },
      { user: NaN, system: 1 }, { user: Infinity, system: 1 }, { user: 1, system: 2 ** 53 },
    ];
    for (const value of previous)
      try {
        cpuUsage(value);
      } catch (error) {
        console.log(error.name, error.code, error.message, error instanceof RangeError);
      }
  `,
};

export default c;
