import type { ParityCase } from '../../src/types.ts';

// `events.getMaxListeners` on targets that are not EventEmitters. Node: 0 for an `AbortSignal`,
// `defaultMaxListeners` (read at construction) for an `EventTarget`; rifty throws
// ERR_INVALID_ARG_TYPE. Declared: owner
// docs/backlog/runtime-js/stream-core-abort-listeners-host-event-target.md (remainder 1). Each
// declared line is Node's exact line; another Node line stays and reds the row.
// After `setMaxListeners` both agree.
const DECLARED: ReadonlyMap<string, string> = new Map([
  ['AbortController signal 0', 'AbortController signal throws ERR_INVALID_ARG_TYPE'],
  ['AbortSignal.abort() 0', 'AbortSignal.abort() throws ERR_INVALID_ARG_TYPE'],
  ['EventTarget 10', 'EventTarget throws ERR_INVALID_ARG_TYPE'],
]);

const c: ParityCase = {
  code: `
    const { getMaxListeners, setMaxListeners, defaultMaxListeners } = require('node:events');
    const row = (name, f) => {
      try { console.log(name, f()); } catch (e) { console.log(name, 'throws', e.code); }
    };
    row('AbortController signal', () => getMaxListeners(new AbortController().signal));
    row('AbortSignal.abort()', () => getMaxListeners(AbortSignal.abort()));
    row('EventTarget', () => getMaxListeners(new EventTarget()));
    row('default', () => defaultMaxListeners);
    const et = new EventTarget();
    setMaxListeners(101, et);
    row('EventTarget after set', () => getMaxListeners(et));
    const signal = new AbortController().signal;
    setMaxListeners(7, signal);
    row('AbortSignal after set', () => getMaxListeners(signal));
  `,
  nodeDeclared: (stdout) =>
    stdout
      .split('\n')
      .map((line) => DECLARED.get(line) ?? line)
      .join('\n'),
};

export default c;
