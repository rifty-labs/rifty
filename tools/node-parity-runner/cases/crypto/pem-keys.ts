import { readFileSync } from 'node:fs';

/** Node v24.16.0's own `test/fixtures/keys`, as files of a case's directory. */
const KEYS = new URL(
  '../../../../packages/runtime-js/tests/fixtures/node-crypto/test/fixtures/keys/',
  import.meta.url,
);
export const pemKeys = (...names: string[]): Record<string, string> =>
  Object.fromEntries(
    names.map((name) => [`${name}.pem`, readFileSync(new URL(`${name}.pem`, KEYS), 'utf8')]),
  );
