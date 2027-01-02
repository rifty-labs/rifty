/** `node tests/fixtures/real-tools/capture.ts <name>`: asks the tools anew; refuses versions other than the record's. */
import { writeFileSync } from 'node:fs';
import { type Rows, fileOf, otherTool, recording } from './index.ts';

const name = process.argv[2] ?? '';
const { versions } = recording(name);
const other = otherTool(versions);
if (other) throw new Error(`${name}: ${other}`);
const { rows } = (await import(`./${name}.ts`)) as { rows: Rows<unknown> };
const answers = Object.fromEntries(
  await Promise.all(Object.entries(rows).map(async ([row, ask]) => [row, await ask()])),
);
writeFileSync(fileOf(name), `${JSON.stringify({ versions, answers }, null, 2)}\n`);
