import type { ParityCase } from '../../src/types.ts';

// What observe() does with a type it has no entries for, alone, first, last and beside a known one.
// rifty treats Node's `gc`, `dns`, … so too (`perf_hooks.test.ts`).
const c: ParityCase = {
  code: `
    const { PerformanceObserver, performance } = require('node:perf_hooks');
    const uses = [
      [{ type: 'nope' }], [{ type: 'nope', buffered: true }, { type: 'mark' }],
      [{ type: 'nope' }, { entryTypes: ['mark'] }], [{ type: 'mark' }, { type: 'nope' }],
      [{ entryTypes: [] }], [{ entryTypes: ['nope'] }, { type: 'mark' }],
      [{ entryTypes: ['nope', 'mark'] }], [{ entryTypes: ['mark'] }, { entryTypes: ['nope'] }],
      [{}], [{ entryTypes: 'gc' }], [{ type: 'mark', entryTypes: ['mark'] }],
    ];
    for (const options of uses) {
      const observer = new PerformanceObserver(() => {});
      const out = options.map((option) => {
        try {
          return String(observer.observe(option));
        } catch (error) {
          return [error.name, error.code, error.message].join(' ');
        }
      });
      performance.mark('m');
      console.log(JSON.stringify(options), out.join(' | '), observer.takeRecords().length);
      observer.disconnect();
    }
  `,
};

export default c;
