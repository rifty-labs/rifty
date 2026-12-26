import type { ParityCase } from '../../src/types.ts';
import { sourceMapFiles } from './source-map-files.ts';

/** A Worker's own option, its state apart from its parent's (ADR-0670). */
export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: 2,
  code: `
    const { Worker } = require('node:worker_threads');
    const run = (options) => new Promise((resolve, reject) => {
      new Worker('./thread.cjs', options).on('message', (text) => console.log(text)).on('error', reject).on('exit', resolve);
    });
    (async () => {
      await run({ execArgv: ['--enable-source-maps'] });
      await run({});
      console.log(process.sourceMapsEnabled);
    })();
  `,
  setup: {
    files: {
      ...sourceMapFiles,
      'thread.cjs': `
        const { Service } = require('./mapped/tsc/service.js');
        let text = process.sourceMapsEnabled + ' ';
        try { new Service({ name: 'thread' }).fail(); }
        catch ({ stack }) { text += stack.split('\\n').slice(0, 2).join().replace(/\\(.*\\/mapped\\//, '(<R>/'); }
        require('node:worker_threads').parentPort.postMessage(text);
      `,
    },
  },
} satisfies ParityCase;
