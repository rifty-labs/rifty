import type { ParityCase } from '../../src/types.ts';
import { sourceMapFiles } from './source-map-files.ts';
import {
  SOURCE_MAPS_API,
  SOURCE_MAPS_ESM,
  SOURCE_MAPS_FATAL,
  schemeFiles,
} from './source-map-programs.ts';

/**
 * Stacks of built programs with source maps on (ADR-0670): files `tsc` and esbuild write, a map beside
 * the file and inline, a bundle of one line, `node_modules`; turned on by the option, `NODE_OPTIONS`,
 * `process` and `module`. Cut: frames outside the program, a fatal report's
 * text above the error and its last line.
 */
const PRINT =
  "console.log(process.sourceMapsEnabled, process.execArgv.join()); require('./mapped/tsc/main.js').start('option');";

const RUNS: readonly (readonly [args: readonly string[], nodeOptions?: string])[] = [
  [['api.cjs']],
  [['--enable-source-maps', 'print.cjs']],
  [['print.cjs'], '--enable-source-maps'],
  [['--no-enable-source-maps', 'print.cjs'], '--enable-source-maps'],
  [['esm.mjs']],
  [['--enable-source-maps', 'print.mjs']],
  [['--enable-source-maps', 'fatal.cjs']],
  [['--enable-source-maps', 'fatal.mjs']],
  [['--enable-source-maps', 'scheme.cjs']],
  [['--enable-source-maps', 'reject.cjs']],
];

export default {
  kind: 'child-worker',
  expectedPhysicalWorkers: RUNS.length,
  drainCapMs: 60_000,
  code: `
    const { spawn } = require('node:child_process');
    const own = (text) => text.split('\\n').filter((l) => !/^ +at /.test(l) || /<R>|mapped|webpack/.test(l))
      .map((l) => l.replace(/(file:\\/\\/)?(?:\\/[^ ()]*)?\\/mapped\\//, '$1<R>/')).join('\\n');
    (async () => {
      for (const [args, NODE_OPTIONS] of ${JSON.stringify(RUNS)}) {
        const child = spawn('node', args, { env: { ...process.env, ...(NODE_OPTIONS && { NODE_OPTIONS }) } });
        const text = { stdout: '', stderr: '' };
        for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (part) => { text[name] += part; });
        const status = await new Promise((resolve) => child.on('close', resolve));
        console.log('$', NODE_OPTIONS ?? '', args.join(' '), status);
        console.log(own(text.stdout));
        console.log(own(text.stderr.slice(Math.max(0, text.stderr.search(/^\\w*Error: /m))).replace(/\\s*(Node.js v\\S+\\s*)?$/, '')));
      }
    })();
  `,
  setup: {
    files: {
      ...sourceMapFiles,
      ...schemeFiles,
      'api.cjs': SOURCE_MAPS_API,
      'print.cjs': PRINT,
      'esm.mjs': SOURCE_MAPS_ESM,
      'print.mjs': "import { start } from './mapped/esm/main.mjs'; await start('option');",
      'fatal.cjs': SOURCE_MAPS_FATAL,
      'fatal.mjs':
        "import { Service } from './mapped/esm-line/main.mjs'; new Service({ name: 'fatal' }).fail();",
      'scheme.cjs': SOURCE_MAPS_FATAL.replaceAll('/tsc/', '/scheme/'),
      'reject.cjs':
        "Error.stackTraceLimit = 3; const { Service } = require('./mapped/tsc/service.js'); new Service({ name: 'later' }).later();",
    },
  },
} satisfies ParityCase;
