import type { ParityCase } from '../../src/types.ts';

/**
 * `process` members few programs call: shape, arguments and what the honest ones do. What throws by
 * name instead (`resourceUsage`, a report) is `builtins/loud-members.test.ts`; `abort` ends a child:
 * `process/abort-child`.
 */
const c: ParityCase = {
  code: `
    const process = require('node:process');
    const shape = (key) => {
      const { value, writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(process, key);
      return [key, typeof value, value.name, value.length, writable, enumerable, configurable].join();
    };
    for (const key of ['abort', 'ref', 'unref', 'availableMemory', 'resourceUsage', 'threadCpuUsage'])
      console.log(shape(key));
    const free = process.availableMemory();
    console.log(Number.isSafeInteger(free), free > 0, free <= process.constrainedMemory());

    const heard = [];
    const timer = { x: 1, ref() { heard.push('ref ' + this.x); return 7; }, unref() { heard.push('unref ' + this.x); } };
    const named = {
      [Symbol.for('nodejs.ref')]() { heard.push('symbol ref'); },
      [Symbol.for('nodejs.unref')]() { heard.push('symbol unref'); },
      ref() { heard.push('not this'); },
      unref() { heard.push('not this'); },
    };
    for (const each of [timer, named, {}, { ref: 1, unref: 'a' }, null, undefined, 5, 'text'])
      heard.push(process.ref(each), process.unref(each));
    console.log(heard);
    const { unref } = process;
    const waits = setTimeout(() => console.log('not reached'), 5000);
    unref(waits);
    console.log(waits.hasRef());

    const { threadCpuUsage } = process;
    for (const value of [
      1, true, 'a', [], () => {}, {}, { user: 1 }, { user: '1', system: 1 }, { user: 1, system: null },
      { user: -1, system: 1 }, { user: 1, system: -1 }, { user: NaN, system: 1 }, { user: 1, system: 2 ** 53 },
    ])
      try {
        threadCpuUsage(value);
      } catch (error) {
        console.log(error.name, error.code, error.message);
      }

    const { report } = process;
    const own = Object.getOwnPropertyDescriptor(process, 'report');
    console.log(typeof own.get, typeof own.set, own.enumerable, own.configurable);
    console.log(report);
    for (const key of Object.keys(report)) console.log(key, typeof report[key] === 'function' ? report[key].length : report[key]);
    report.directory = '/tmp';
    report.filename = 'r.json';
    report.compact = report.excludeNetwork = report.excludeEnv = true;
    report.signal = 'SIGQUIT';
    report.reportOnFatalError = report.reportOnSignal = report.reportOnUncaughtException = false;
    console.log(JSON.stringify(report));
    for (const [key, value] of [
      ['directory', 1], ['filename', null], ['compact', 1], ['excludeNetwork', 'a'], ['excludeEnv', 0],
      ['signal', 'SIGNOPE'], ['signal', 1], ['reportOnFatalError', 1], ['reportOnSignal', 'a'],
      ['reportOnUncaughtException', 1],
    ])
      try {
        report[key] = value;
      } catch (error) {
        console.log(key, error.name, error.code, error.message);
      }
  `,
};

export default c;
