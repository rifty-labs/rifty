import { expect, it } from 'vitest';
import { transformEsm } from '../src/module-loader/esm-ast.ts';

it('classifies local exports without scanning every import for each one', () => {
  const names = Array.from({ length: 512 }, (_, i) => `item${i}`);
  const source = [
    `import { ${names.join(',')} } from 'lib';`,
    "import d from 'd'; import * as ns from 'ns';",
    "import asset from './asset' with { type: 'file' };",
    `export { ${names.join(',')}, d as alias, ns, asset };`,
    'export const local = 1;',
  ].join('\n');
  const original = Array.prototype.some;
  let visits = 0;
  Array.prototype.some = function (
    this: unknown[],
    callback: (value: unknown, index: number, array: unknown[]) => unknown,
    self?: unknown,
  ) {
    return original.call(this, (value, index, array) => {
      if (this.length === names.length + 2) visits++;
      return callback.call(self, value, index, array);
    });
  };
  let body: string;
  try {
    body = transformEsm(source, '/many.mjs').instantiationBody;
  } finally {
    Array.prototype.some = original;
  }
  expect(body).toContain('"asset"');
  expect(body).toContain('"local"');
  expect(body).not.toMatch(/"item\d+"|"alias"/);
  expect(body.match(/defineProperty/g)).toHaveLength(2);
  expect(visits).toBeLessThan(names.length * 4);
});
