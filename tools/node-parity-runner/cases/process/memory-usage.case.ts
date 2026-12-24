import type { ParityCase } from '../../src/types.ts';

// process.memoryUsage() and .rss() as Node's (the harness host installs node:process's reading;
// what a browser tab and the isolate host read: compat process.md).
const c: ParityCase = {
  code: `
    const process = require('node:process');
    const { memoryUsage } = process;
    const usage = memoryUsage();
    console.log(Object.keys(usage).join(','));
    console.log(Object.values(usage).every((v) => Number.isInteger(v) && v > 0));
    console.log(Object.getPrototypeOf(usage) === Object.prototype, usage.heapUsed <= usage.heapTotal);
    console.log(Number.isInteger(memoryUsage.rss()), memoryUsage === process.memoryUsage);
    console.log(memoryUsage.name, memoryUsage.length, memoryUsage.rss.name, Object.keys(memoryUsage).join(','));
    console.log(JSON.stringify(Object.getOwnPropertyDescriptor(process, 'memoryUsage')));
  `,
};

export default c;
