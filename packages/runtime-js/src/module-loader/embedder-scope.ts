import { browserGlobals, isWorker } from '@riftydev/io';

const TESTED = /\btypeof[\s(]+XMLHttpRequest\b/;
const realm = globalThis as { XMLHttpRequest?: unknown };
// Outside a Worker there is none of the browser's: Node's global may have a polyfill by now.
const browsers = isWorker() ? realm.XMLHttpRequest : undefined;
const scope = {
  // Inherited: a module's `delete XMLHttpRequest` leaves it for the others.
  __proto__: {
    __proto__: null,
    // Over the global, not instead of it: a polyfill put there is read back.
    get XMLHttpRequest() {
      return realm.XMLHttpRequest === browsers ? undefined : realm.XMLHttpRequest;
    },
    set XMLHttpRequest(value) {
      realm.XMLHttpRequest = value;
    },
  },
};

/**
 * What a module runs `with` in a realm that keeps the browser's names (ADR-0675 §7): axios sends its
 * requests past rifty's network where it finds an `XMLHttpRequest`. Only a module that tests for one:
 * inside `with` each read of a free name is a lookup, and big glue (sql.js, pdfmake) has `new XMLHttpRequest`. None in Node or an isolate, which have no such class.
 */
export function embedderScope(source: string): object | undefined {
  return browsers !== undefined && browserGlobals() === globalThis && TESTED.test(source)
    ? scope
    : undefined;
}
