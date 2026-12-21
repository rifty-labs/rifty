import type { ParityCase } from '../../src/types.ts';

/**
 * The global console's methods that print through another (Node v24.16.0: bound to the global
 * object, `this.log` / `this.warn` / `this.error`) reach a program's own `console.log` /
 * `console.warn` / `console.error`; `dirxml` and `groupCollapsed` are `log` and `group` themselves.
 * A `new Console`'s the same through its own properties.
 */
const c: ParityCase = {
  code: `
    const { Console } = require('node:console');
    const lines = [];
    const saved = {};
    for (const key of ['log', 'warn', 'error', 'group']) {
      saved[key] = console[key];
      console[key] = (...a) => lines.push(key + ':' + a.map(String).join('|'));
    }
    try {
      saved.group.call(console, 'label', 1);
      console.count();
      console.count('k');
      console.table([{ a: 1 }]);
      console.table(5);
      console.assert(false, 'assert %s', 'x');
      console.assert(false, { o: 1 });
      console.dirxml('dirxml', 2);
      console.groupCollapsed('collapsed');
      console.trace.length;
      console.groupEnd();
      console.groupEnd();
    } finally {
      for (const key of Object.keys(saved)) console[key] = saved[key];
    }
    console.log(JSON.stringify(lines));
    const own = [];
    const w = { write() {} };
    const logger = new Console({ stdout: w, ignoreErrors: false });
    logger.log = (...a) => own.push('log:' + a.join('|'));
    logger.warn = (...a) => own.push('warn:' + a.join('|'));
    logger.group('g');
    logger.count();
    logger.assert(false, 'a');
    logger.table(3);
    console.log(JSON.stringify(own));
  `,
};

export default c;
