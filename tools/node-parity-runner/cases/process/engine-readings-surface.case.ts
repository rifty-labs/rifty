import type { ParityCase } from '../../src/types.ts';

// Members whose reading no browser gives sit where Node has them (a call throws by name,
// `loud-members.test.ts`); `inspector.url()` answers as Node does with no inspector listening.
const c: ParityCase = {
  kind: 'esm',
  code: `
    import process, { cpuUsage } from 'node:process';
    import v8 from 'node:v8';
    import inspector, { url } from 'node:inspector';
    import promises from 'node:inspector/promises';

    const shape = (owner, key) => {
      const d = Object.getOwnPropertyDescriptor(owner, key);
      return [typeof d.value, d.value.name, d.value.length, d.enumerable, d.writable, d.configurable].join();
    };
    console.log(shape(process, 'cpuUsage'), cpuUsage === process.cpuUsage);
    console.log(typeof v8.getHeapSpaceStatistics, v8.getHeapSpaceStatistics.name);
    console.log(shape(inspector, 'url'), url(), url === inspector.url, promises.url === url);
    console.log(Object.keys(inspector).sort().join(), Object.keys(promises).sort().join());
  `,
};

export default c;
