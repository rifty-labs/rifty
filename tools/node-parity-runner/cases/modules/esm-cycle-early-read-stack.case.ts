import type { ParityCase } from '../../src/types.ts';

/**
 * A cycle's export read before it is set (F01): the stack starts at the reader, as Node's binding has
 * no function, whoever reads it (`e.stack`, a guest's `Error.prepareStackTrace`) at any `stackTraceLimit`.
 * `a.mjs` imports `b.mjs`, which reads `a.mjs`'s export while `a.mjs` waits.
 */
const forms: Record<string, (at: string) => Record<string, string>> = {
  direct: (at) => ({ b: `import { value } from '${at}a.mjs';\nexport const x = value;` }),
  namespace: (at) => ({ b: `import * as ns from '${at}a.mjs';\nexport const x = ns.value;` }),
  extends: (at) => ({
    a: `import '${at}b.mjs'; export default class Base {}`,
    b: `import Base from '${at}a.mjs';\nexport class Heir extends Base {}`,
  }),
  // The loader's own throw: no binding of `a.mjs` stands there yet. Message not compared, as in the renamed row.
  'default, an expression': (at) => ({
    a: `import '${at}b.mjs'; export default 5;`,
    b: `import value from '${at}a.mjs';\nexport const x = value;`,
  }),
  // Column not compared, a divergence of its own: rifty places the read, Node the statement.
  'in a function': (at) => ({
    b: `import { value } from '${at}a.mjs';\nfunction read() { return value; }\nread();`,
  }),
  // Message not compared, a divergence of its own: rifty names the export, Node the reader's binding.
  're-export, renamed': (at) => ({
    b: `import { far } from '${at}n.mjs';\nexport const x = far;`,
    n: `export { value as far } from '${at}a.mjs';`,
  }),
  'export *': (at) => ({
    b: `import { value } from '${at}n.mjs';\nexport const x = value;`,
    n: `export * from '${at}a.mjs';`,
  }),
};
/** How each row reads the error. */
const reads = ['text', 'sites', 'limit 1', 'recaptured', 'own class'];
const apart: Record<string, 'column' | 'message'> = {
  'default, an expression': 'message',
  'in a function': 'column',
  're-export, renamed': 'message',
};

const files: Record<string, string> = {};
const rows: [name: string, read: string, apart?: string][] = [];
for (const [name, form] of Object.entries(forms))
  for (const read of reads) {
    const at = `./${rows.length}-`;
    const own = { a: `import '${at}b.mjs'; export const value = 1;`, ...form(at) };
    for (const [file, text] of Object.entries(own))
      files[`project/${rows.length}-${file}.mjs`] = text;
    rows.push([name, read, apart[name]]);
  }

export default {
  code: "import('./project/main.mjs');",
  setup: {
    files: {
      ...files,
      'project/main.mjs': String.raw`const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
const cut = (text) => String(text).replaceAll(here, '<R>/');
for (const [index, [name, read, apart]] of ${JSON.stringify(rows)}.entries()) {
  const { stackTraceLimit, prepareStackTrace } = Error;
  if (read === 'limit 1') Error.stackTraceLimit = 1;
  if (read === 'sites') Error.prepareStackTrace = (_, sites) => sites;
  const { ReferenceError } = globalThis;
  if (read === 'own class')
    globalThis.ReferenceError = class extends ReferenceError { constructor(text) { super(text); Object.freeze(this); } };
  let error;
  try { await import('./' + index + '-a.mjs'); } catch (thrown) { error = thrown; }
  globalThis.ReferenceError = ReferenceError;
  const noColumn = (text) => apart === 'column' ? String(text).replace(/(:\d+):\d+/g, '$1') : text;
  let seen;
  if (read === 'sites') {
    const [site] = error.stack;
    Error.prepareStackTrace = prepareStackTrace;
    seen = [cut(site.getFileName()), site.getLineNumber(), apart === 'column' ? '' : site.getColumnNumber(),
      site.getFunctionName(), site.getTypeName(), site.isToplevel()].join();
  } else if (read === 'recaptured') {
    // The own 'stack' it has, and a guest's own capture of it from here.
    const own = Object.getOwnPropertyDescriptor(error, 'stack');
    const shape = Object.entries(own).map(([key, value]) => key + ':' + typeof value).join();
    Error.captureStackTrace(error);
    seen = shape + ' | ' + cut(error.stack.split('\n')[1]);
  } else {
    const lines = error.stack.split('\n');
    seen = (read === 'own class' ? (error.constructor === ReferenceError) + ' ' : '') + cut(noColumn(read === 'limit 1' ? lines.slice(1).join(' | ') : lines[1]).trim());
  }
  Error.stackTraceLimit = stackTraceLimit;
  console.log(name + ', ' + read + ':', error.name, apart === 'message' ? '' : error.message, '=>', seen);
}
`,
    },
  },
} satisfies ParityCase;
