import type { ParityCase } from '../../src/types.ts';

const EXPORTS = [
  '() => new Error()',
  '(() => new Error())',
  'async () => new Error()',
  'function () { return new Error(); }',
  'async function () { return new Error(); }',
  'function* () { yield new Error(); }',
  '(function () { return new Error(); })',
  'class { static make() { return new Error(); } }',
  '(class { constructor() { this.error = new Error(); } })',
  'class { static name = 1; }',
  'class { static { this.seen = this.name; } }',
  'function named() { return new Error(); }',
  '(function named() { return new Error(); })',
];

/** The name of `export default <anonymous>`: `default` on the function and in its frames. */
export default {
  code: `(async () => {
  for (let i = 0; i < ${EXPORTS.length}; i++) {
    const { default: value } = await import('./m' + i + '.mjs');
    const name = Object.getOwnPropertyDescriptor(value, 'name');
    let error;
    try { error = value.make?.() ?? value(); } catch { try { error = new value().error; } catch {} }
    error = await error;
    if (error?.next) error = error.next().value;
    console.log(i, JSON.stringify(name), value.seen, /^    at (.*?)(?: \\(|file:|$)/m.exec(String(error?.stack))?.[1]);
  }
})();`,
  setup: {
    files: Object.fromEntries(EXPORTS.map((text, i) => [`m${i}.mjs`, `export default ${text}\n`])),
  },
} satisfies ParityCase;
